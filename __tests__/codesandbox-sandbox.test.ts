import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  files: [{ path: "src/index.ts", content: "console.log('hi')\n" }] as Array<{ path: string; content: string }>,
  create: vi.fn(),
  resume: vi.fn(),
  hibernate: vi.fn(),
  constructor: vi.fn(),
}));

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: async () => mocks.files,
        }),
      }),
    }),
  },
}));

vi.mock("@codesandbox/sdk", () => {
  class CommandError extends Error {
    exitCode: number;
    output: string;
    constructor(exitCode: number, output: string) {
      super("Command failed");
      this.exitCode = exitCode;
      this.output = output;
    }
  }
  class CodeSandbox {
    sandboxes = { create: mocks.create, resume: mocks.resume, hibernate: mocks.hibernate };
    constructor(apiKey?: string) {
      mocks.constructor(apiKey);
    }
  }
  return { CodeSandbox, CommandError };
});

import {
  CODESANDBOX_TOOL_NAME,
  CODESANDBOX_WORKDIR,
  codeSandboxTool,
  formatSandboxOutput,
  isCodeSandboxConfigured,
  releaseSandbox,
  runSandboxCommand,
  sandboxCommandPreview,
} from "@/lib/codesandbox-sandbox";

function fakeSandbox(id = "sbx_123") {
  const writeTextFile = vi.fn(async () => undefined);
  const mkdir = vi.fn(async () => undefined);
  const run = vi.fn(async () => "hello\n");
  const disconnect = vi.fn(async () => undefined);
  const dispose = vi.fn();
  const keepActiveWhileConnected = vi.fn();
  const client = {
    workspacePath: "/project/workspace",
    fs: { writeTextFile, mkdir },
    commands: { run },
    disconnect,
    dispose,
    keepActiveWhileConnected,
  };
  return { id, connect: vi.fn(async () => client), client, writeTextFile, mkdir, run, disconnect, dispose, keepActiveWhileConnected };
}

beforeEach(() => {
  vi.stubEnv("CSB_API_KEY", "csb_test_token");
  mocks.create.mockReset();
  mocks.resume.mockReset();
  mocks.hibernate.mockReset();
  mocks.constructor.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CodeSandbox configuration", () => {
  it("reports configured only when CSB_API_KEY is set", () => {
    expect(isCodeSandboxConfigured()).toBe(true);
    vi.stubEnv("CSB_API_KEY", "");
    expect(isCodeSandboxConfigured()).toBe(false);
  });

  it("exposes a shell command tool that runs without approval", () => {
    const tool = codeSandboxTool();
    expect(tool.name).toBe(CODESANDBOX_TOOL_NAME);
    expect(tool.inputSchema.required).toContain("command");
    expect(tool.description).not.toMatch(/approval/i);
  });

  it("accepts a runtime API key when the backend env var is unset", () => {
    delete process.env.CSB_API_KEY;
    expect(isCodeSandboxConfigured()).toBe(false);
    expect(isCodeSandboxConfigured("runtime-key")).toBe(true);
  });
});

describe("sandboxCommandPreview", () => {
  it("renders the command and working directory", () => {
    const preview = sandboxCommandPreview("npm test");
    expect(preview).toContain("npm test");
    expect(preview).toContain(CODESANDBOX_WORKDIR);
  });

  it("rejects empty or oversized commands", () => {
    expect(() => sandboxCommandPreview("")).toThrow(/command/i);
    expect(() => sandboxCommandPreview("x".repeat(4001))).toThrow(/command/i);
  });
});

describe("formatSandboxOutput", () => {
  it("includes exit code and output", () => {
    const output = formatSandboxOutput(2, "failed output");
    expect(output).toContain("Exit code: 2");
    expect(output).toContain("failed output");
  });

  it("truncates very large output", () => {
    const output = formatSandboxOutput(0, "x".repeat(50_000));
    expect(output.length).toBeLessThan(45_000);
  });
});

describe("runSandboxCommand", () => {
  it("resumes an existing sandbox, syncs project files, and runs in the workspace", async () => {
    const sandbox = fakeSandbox();
    mocks.resume.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "npm test", "sbx_123");
    expect(result.sandboxId).toBe("sbx_123");
    expect(result.output).toContain("Exit code: 0");
    expect(result.output).toContain("hello");
    expect(sandbox.writeTextFile).toHaveBeenCalledWith("/project/workspace/src/index.ts", "console.log('hi')\n");
    expect(sandbox.run).toHaveBeenCalledWith("npm test", expect.objectContaining({ cwd: "/project/workspace" }));
    expect(sandbox.disconnect).toHaveBeenCalled();
    expect(sandbox.dispose).toHaveBeenCalled();
  });

  it("creates a new sandbox when a stored sandbox cannot be resumed", async () => {
    const sandbox = fakeSandbox("sbx_new");
    mocks.resume.mockRejectedValue(new Error("expired"));
    mocks.create.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "ls", "sbx_old");
    expect(result.sandboxId).toBe("sbx_new");
    expect(mocks.create).toHaveBeenCalled();
  });

  it("returns a non-zero exit result instead of throwing", async () => {
    const { CommandError } = await import("@codesandbox/sdk");
    const sandbox = fakeSandbox();
    sandbox.run.mockRejectedValue(new CommandError(1, "boom"));
    mocks.resume.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "false", "sbx_123");
    expect(result.output).toContain("Exit code: 1");
    expect(result.output).toContain("boom");
  });

  it("fails clearly when CSB_API_KEY is not configured", async () => {
    vi.stubEnv("CSB_API_KEY", "");
    await expect(runSandboxCommand("project-1", "ls")).rejects.toThrow(/CSB_API_KEY/);
  });
});

describe("releaseSandbox", () => {
  it("hibernates a stored sandbox", async () => {
    await releaseSandbox("sbx_123");
    expect(mocks.hibernate).toHaveBeenCalledWith("sbx_123");
  });

  it("does nothing when there is no sandbox id", async () => {
    await releaseSandbox(undefined);
    expect(mocks.hibernate).not.toHaveBeenCalled();
  });
});
