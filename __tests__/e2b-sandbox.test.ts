import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  files: [{ path: "src/index.ts", content: "console.log('hi')\n" }] as Array<{ path: string; content: string }>,
  connect: vi.fn(),
  create: vi.fn(),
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

vi.mock("e2b", () => {
  class CommandExitError extends Error {
    exitCode: number;
    stdout: string;
    stderr: string;
    constructor(exitCode: number, stdout: string, stderr: string) {
      super("Command failed");
      this.exitCode = exitCode;
      this.stdout = stdout;
      this.stderr = stderr;
    }
  }
  return {
    Sandbox: { connect: mocks.connect, create: mocks.create },
    CommandExitError,
  };
});

import {
  E2B_TOOL_NAME,
  E2B_WORKDIR,
  e2bSandboxTool,
  formatSandboxOutput,
  isE2BConfigured,
  killSandbox,
  runSandboxCommand,
  sandboxCommandPreview,
} from "@/lib/e2b-sandbox";

function fakeSandbox(sandboxId = "sbx_123") {
  const write = vi.fn(async () => []);
  const makeDir = vi.fn(async () => true);
  const run = vi.fn(async () => ({ exitCode: 0, stdout: "hello\n", stderr: "" }));
  const kill = vi.fn(async () => true);
  const setTimeout = vi.fn(async () => undefined);
  return { sandboxId, files: { write, makeDir }, commands: { run }, kill, setTimeout };
}

beforeEach(() => {
  vi.stubEnv("E2B_API_KEY", "e2b_test_key");
  mocks.connect.mockReset();
  mocks.create.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("E2B configuration", () => {
  it("reports configured only when E2B_API_KEY is set", () => {
    expect(isE2BConfigured()).toBe(true);
    vi.stubEnv("E2B_API_KEY", "");
    expect(isE2BConfigured()).toBe(false);
  });

  it("exposes a shell command tool requiring approval copy", () => {
    const tool = e2bSandboxTool();
    expect(tool.name).toBe(E2B_TOOL_NAME);
    expect(tool.inputSchema.required).toContain("command");
    expect(tool.description).toMatch(/approval/i);
  });
});

describe("sandboxCommandPreview", () => {
  it("renders the command and working directory", () => {
    const preview = sandboxCommandPreview("npm test");
    expect(preview).toContain("npm test");
    expect(preview).toContain(E2B_WORKDIR);
  });

  it("rejects empty or oversized commands", () => {
    expect(() => sandboxCommandPreview("")).toThrow(/command/i);
    expect(() => sandboxCommandPreview("x".repeat(4001))).toThrow(/command/i);
  });
});

describe("formatSandboxOutput", () => {
  it("includes exit code, stdout, and stderr", () => {
    const output = formatSandboxOutput(2, "out", "err");
    expect(output).toContain("Exit code: 2");
    expect(output).toContain("stdout:\nout");
    expect(output).toContain("stderr:\nerr");
  });

  it("truncates very large output", () => {
    const output = formatSandboxOutput(0, "x".repeat(50_000), "");
    expect(output.length).toBeLessThan(45_000);
  });
});

describe("runSandboxCommand", () => {
  it("reuses an existing sandbox, syncs project files, and runs in the project directory", async () => {
    const sandbox = fakeSandbox();
    mocks.connect.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "npm test", "sbx_123");
    expect(result.sandboxId).toBe("sbx_123");
    expect(result.output).toContain("Exit code: 0");
    expect(result.output).toContain("hello");
    expect(sandbox.files.write).toHaveBeenCalledWith([
      { path: `${E2B_WORKDIR}/src/index.ts`, data: "console.log('hi')\n" },
    ]);
    expect(sandbox.commands.run).toHaveBeenCalledWith("npm test", expect.objectContaining({ cwd: E2B_WORKDIR }));
  });

  it("creates a new sandbox when an existing id cannot be connected", async () => {
    const sandbox = fakeSandbox("sbx_new");
    mocks.connect.mockRejectedValue(new Error("sandbox expired"));
    mocks.create.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "ls", "sbx_old");
    expect(result.sandboxId).toBe("sbx_new");
    expect(mocks.create).toHaveBeenCalled();
  });

  it("returns a non-zero exit result instead of throwing", async () => {
    const { CommandExitError } = await import("e2b");
    const sandbox = fakeSandbox();
    sandbox.commands.run.mockRejectedValue(new CommandExitError(1, "partial", "boom"));
    mocks.connect.mockResolvedValue(sandbox);

    const result = await runSandboxCommand("project-1", "false", "sbx_123");
    expect(result.output).toContain("Exit code: 1");
    expect(result.output).toContain("boom");
  });

  it("fails clearly when E2B is not configured", async () => {
    vi.stubEnv("E2B_API_KEY", "");
    await expect(runSandboxCommand("project-1", "ls")).rejects.toThrow(/E2B_API_KEY/);
  });
});

describe("killSandbox", () => {
  it("connects and kills a stored sandbox", async () => {
    const sandbox = fakeSandbox("sbx_123");
    mocks.connect.mockResolvedValue(sandbox);
    await killSandbox("sbx_123");
    expect(sandbox.kill).toHaveBeenCalled();
  });

  it("does nothing when there is no sandbox id", async () => {
    await killSandbox(undefined);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
