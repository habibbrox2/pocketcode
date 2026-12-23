import { asc, eq } from "drizzle-orm";
import { CommandExitError, Sandbox } from "e2b";
import { db } from "@/db";
import { projectFiles } from "@/db/schema";
import type { ProviderTool } from "./provider";

export const E2B_TOOL_NAME = "sandbox_run_command";
export const E2B_WORKDIR = "/home/user/project";

const SANDBOX_TIMEOUT_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_LENGTH = 4000;
const MAX_SYNC_FILES = 250;
const MAX_SYNC_BYTES = 5_000_000;
const MAX_OUTPUT_CHARS = 32_000;

export function isE2BConfigured(): boolean {
  return Boolean(process.env.E2B_API_KEY?.trim());
}

export function e2bSandboxTool(): ProviderTool {
  return {
    name: E2B_TOOL_NAME,
    description:
      "Run a shell command in an isolated E2B Linux sandbox that contains the current project files. Requires user approval. Sandbox-only changes are ephemeral and do not modify the project files.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: `Shell command to run in ${E2B_WORKDIR}.`,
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
    "E2B sandbox command:",
    "```sh",
    command,
    "```",
    `Working directory: ${E2B_WORKDIR}`,
    "The project files are synced from the workspace before running. Changes made only inside the sandbox are ephemeral.",
  ].join("\n");
}

function clip(value: string) {
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated …`;
}

export function formatSandboxOutput(exitCode: number, stdout?: string | null, stderr?: string | null): string {
  const parts = [`Exit code: ${exitCode}`];
  if (stdout?.trim()) parts.push(`stdout:\n${stdout.trimEnd()}`);
  if (stderr?.trim()) parts.push(`stderr:\n${stderr.trimEnd()}`);
  if (!stdout?.trim() && !stderr?.trim()) parts.push("(no output)");
  return clip(parts.join("\n\n"));
}

async function loadProjectFiles(projectId: string) {
  const files = await db
    .select()
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId))
    .orderBy(asc(projectFiles.path));
  if (files.length > MAX_SYNC_FILES) {
    throw new Error(`Project has ${files.length} files; the E2B sandbox sync limit is ${MAX_SYNC_FILES}.`);
  }
  const totalBytes = files.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SYNC_BYTES) {
    throw new Error(`Project files total ${totalBytes} bytes; the E2B sandbox sync limit is ${MAX_SYNC_BYTES} bytes.`);
  }
  return files;
}

async function connectOrCreate(sandboxId?: string) {
  if (sandboxId) {
    try {
      return await Sandbox.connect(sandboxId, { timeoutMs: SANDBOX_TIMEOUT_MS });
    } catch {
      // The previous sandbox timed out or was killed; create a fresh one below.
    }
  }
  return Sandbox.create({ timeoutMs: SANDBOX_TIMEOUT_MS });
}

export async function runSandboxCommand(
  projectId: string,
  commandInput: unknown,
  sandboxId?: string,
): Promise<{ sandboxId: string; output: string }> {
  if (!isE2BConfigured()) {
    throw new Error("E2B sandbox is not configured. Set E2B_API_KEY on the backend.");
  }
  const command = validateSandboxCommand(commandInput);
  const files = await loadProjectFiles(projectId);
  const sandbox = await connectOrCreate(sandboxId);
  try {
    if (typeof sandbox.setTimeout === "function") {
      await sandbox.setTimeout(SANDBOX_TIMEOUT_MS).catch(() => undefined);
    }
    const directories = Array.from(
      new Set(
        files
          .map((file) => {
            const parts = file.path.split("/");
            parts.pop();
            return parts.length ? `${E2B_WORKDIR}/${parts.join("/")}` : E2B_WORKDIR;
          })
          .filter(Boolean),
      ),
    ).sort();
    for (const directory of directories) {
      await sandbox.files.makeDir(directory).catch(() => false);
    }
    if (files.length) {
      await sandbox.files.write(
        files.map((file) => ({
          path: `${E2B_WORKDIR}/${file.path}`,
          data: file.content,
        })),
      );
    }

    let exitCode = 0;
    let stdout = "";
    let stderr = "";
    try {
      const result = await sandbox.commands.run(command, {
        cwd: E2B_WORKDIR,
        timeoutMs: COMMAND_TIMEOUT_MS,
      });
      exitCode = result.exitCode;
      stdout = result.stdout ?? "";
      stderr = result.stderr ?? "";
    } catch (error) {
      if (error instanceof CommandExitError) {
        exitCode = error.exitCode ?? 1;
        stdout = error.stdout ?? "";
        stderr = error.stderr ?? "";
      } else {
        throw error;
      }
    }
    return {
      sandboxId: sandbox.sandboxId,
      output: formatSandboxOutput(exitCode, stdout, stderr),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "E2B sandbox command failed";
    throw new Error(`E2B sandbox error: ${message}`);
  }
}

export async function killSandbox(sandboxId?: string | null): Promise<void> {
  if (!sandboxId) return;
  try {
    const sandbox = await Sandbox.connect(sandboxId, { timeoutMs: 30_000 });
    await sandbox.kill();
  } catch {
    // The sandbox may already have expired or been killed.
  }
}
