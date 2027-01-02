import { asc, eq } from "drizzle-orm";
import { CodeSandbox, CommandError } from "@codesandbox/sdk";
import { db } from "@/db";
import { projectFiles } from "@/db/schema";
import type { ProviderTool } from "./provider";

export const CODESANDBOX_TOOL_NAME = "sandbox_run_command";
export const CODESANDBOX_WORKDIR = "/project/workspace";

const MAX_COMMAND_LENGTH = 4000;
const MAX_SYNC_FILES = 250;
const MAX_SYNC_BYTES = 5_000_000;
const MAX_OUTPUT_CHARS = 32_000;

export function isCodeSandboxConfigured(preferenceKey = ""): boolean {
  return Boolean(process.env.CSB_API_KEY?.trim() || preferenceKey.trim());
}

export function codeSandboxTool(): ProviderTool {
  return {
    name: CODESANDBOX_TOOL_NAME,
    description:
      "Run a shell command in an isolated CodeSandbox VM that contains the current project files. Sandbox-only changes are ephemeral and do not modify the project files.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Shell command to run in the CodeSandbox workspace.",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  };
}

export function validateSandboxCommand(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("sandbox_run_command requires a non-empty command.");
  }
  const command = value.trim();
  if (command.length > MAX_COMMAND_LENGTH) {
    throw new Error(`Sandbox command must be under ${MAX_COMMAND_LENGTH} characters.`);
  }
  return command;
}

export function sandboxCommandPreview(value: unknown): string {
  const command = validateSandboxCommand(value);
  return [
    "CodeSandbox command:",
    "```sh",
    command,
    "```",
    `Working directory: ${CODESANDBOX_WORKDIR}`,
    "The project files are synced from the workspace before running. Changes made only inside the sandbox are ephemeral.",
  ].join("\n");
}

function clip(value: string) {
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated …`;
}

export function formatSandboxOutput(exitCode: number, output?: string | null): string {
  const trimmed = output?.trimEnd() ?? "";
  return clip(`Exit code: ${exitCode}\n\n${trimmed || "(no output)"}`);
}

async function loadProjectFiles(projectId: string) {
  const files = await db
    .select()
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId))
    .orderBy(asc(projectFiles.path));
  if (files.length > MAX_SYNC_FILES) {
    throw new Error(`Project has ${files.length} files; the CodeSandbox sync limit is ${MAX_SYNC_FILES}.`);
  }
  const totalBytes = files.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SYNC_BYTES) {
    throw new Error(`Project files total ${totalBytes} bytes; the CodeSandbox sync limit is ${MAX_SYNC_BYTES} bytes.`);
  }
  return files;
}

function createSdk(preferenceKey = "") {
  const apiKey = process.env.CSB_API_KEY?.trim() || preferenceKey.trim();
  if (!apiKey) throw new Error("CodeSandbox is not configured. Add a CodeSandbox API key in Settings \u2192 Capabilities, or set CSB_API_KEY on the backend.");
  return new CodeSandbox(apiKey);
}

export async function runSandboxCommand(
  projectId: string,
  commandInput: unknown,
  sandboxId?: string,
  preferenceKey = "",
): Promise<{ sandboxId: string; output: string }> {
  if (!isCodeSandboxConfigured(preferenceKey)) {
    throw new Error("CodeSandbox is not configured. Add a CodeSandbox API key in Settings \u2192 Capabilities, or set CSB_API_KEY on the backend.");
  }
  const command = validateSandboxCommand(commandInput);
  const files = await loadProjectFiles(projectId);
  const sdk = createSdk(preferenceKey);
  let sandbox;
  if (sandboxId) {
    try {
      sandbox = await sdk.sandboxes.resume(sandboxId);
    } catch {
      sandbox = await sdk.sandboxes.create();
    }
  } else {
    sandbox = await sdk.sandboxes.create();
  }

  let client;
  try {
    client = await sandbox.connect();
    client.keepActiveWhileConnected(true);
    const workdir = client.workspacePath || CODESANDBOX_WORKDIR;
    const directories = Array.from(
      new Set(
        files
          .map((file) => {
            const parts = file.path.split("/");
            parts.pop();
            return parts.length ? `${workdir}/${parts.join("/")}` : workdir;
          })
          .filter(Boolean),
      ),
    ).sort();
    for (const directory of directories) {
      await client.fs.mkdir(directory, true).catch(() => undefined);
    }
    for (const file of files) {
      await client.fs.writeTextFile(`${workdir}/${file.path}`, file.content);
    }

    let exitCode = 0;
    let output = "";
    try {
      output = await client.commands.run(command, { cwd: workdir });
    } catch (error) {
      if (error instanceof CommandError) {
        exitCode = error.exitCode;
        output = error.output;
      } else {
        throw error;
      }
    }
    return {
      sandboxId: sandbox.id,
      output: formatSandboxOutput(exitCode, output),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "CodeSandbox command failed";
    throw new Error(`CodeSandbox error: ${message}`);
  } finally {
    if (client) {
      client.keepActiveWhileConnected(false);
      await client.disconnect().catch(() => undefined);
      client.dispose();
    }
  }
}

export async function releaseSandbox(sandboxId?: string | null): Promise<void> {
  if (!sandboxId || !isCodeSandboxConfigured()) return;
  try {
    const sdk = createSdk();
    await sdk.sandboxes.hibernate(sandboxId);
  } catch {
    // The sandbox may already be hibernating or expired.
  }
}
