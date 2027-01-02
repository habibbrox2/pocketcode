import { describe, expect, it } from "vitest";
import {
  buildPistonPayload,
  formatPistonRun,
  normalizePistonLanguage,
  runCodePreview,
  validateRunCodeInput,
} from "../src/lib/piston-runtime";
import {
  buildSandpackFiles,
  detectPreviewEntry,
  detectPreviewTemplate,
} from "../src/lib/preview-runtime";

describe("Piston run_code validation", () => {
  it("normalizes language aliases", () => {
    expect(normalizePistonLanguage("Python3")).toBe("python");
    expect(normalizePistonLanguage(" node ")).toBe("javascript");
    expect(normalizePistonLanguage("golang")).toBe("go");
    expect(normalizePistonLanguage("cpp")).toBe("c++");
    expect(normalizePistonLanguage("TypeScript")).toBe("typescript");
  });

  it("validates input and caps", () => {
    expect(validateRunCodeInput({ language: "Python", code: "print(1)" })).toEqual({
      language: "python",
      code: "print(1)",
      stdin: "",
    });
    expect(() => validateRunCodeInput({ language: "python", code: "  " })).toThrow(/non-empty code/);
    expect(() => validateRunCodeInput({ code: "print(1)" })).toThrow(/requires a language/);
    expect(() => validateRunCodeInput({ language: "python", code: "x".repeat(20_001) })).toThrow(/under 20000/);
    expect(() => validateRunCodeInput({ language: "python", code: "ok", stdin: "y".repeat(4_001) })).toThrow(/stdin/);
  });

  it("builds the Piston execute payload", () => {
    const payload = buildPistonPayload({ language: "python", code: "print(2)", stdin: "in" }, "3.10.0");
    expect(payload).toEqual({
      language: "python",
      version: "3.10.0",
      files: [{ content: "print(2)" }],
      stdin: "in",
    });
  });

  it("formats runs with exit code, stdout, and stderr", () => {
    const text = formatPistonRun(
      { stdout: "hello\n", stderr: "warn\n", output: "hello\n", code: 0, signal: null },
      "python",
      "3.10.0",
    );
    expect(text).toContain("python 3.10.0 — exit code 0");
    expect(text).toContain("stdout:\nhello");
    expect(text).toContain("stderr:\nwarn");

    const failed = formatPistonRun({ stdout: "", stderr: "boom", code: 1, signal: "SIGKILL" }, "go", "1.16.2");
    expect(failed).toContain("exit code 1 · killed by signal SIGKILL");
    expect(failed).toContain("boom");

    expect(formatPistonRun({ code: 0 }, "python", "3.10.0")).toContain("(no output)");
  });

  it("approval preview discloses the public API", () => {
    const preview = runCodePreview({ language: "js", code: "console.log(1)", stdin: "x" });
    expect(preview).toContain("emkc.org");
    expect(preview).toContain("```javascript");
    expect(preview).toContain("console.log(1)");
    expect(preview).toContain("stdin: x");
  });
});

describe("Sandpack preview detection", () => {
  const file = (path: string, content = "") => ({ path, content });

  it("detects React from package.json dependencies", () => {
    const files = [
      file("package.json", JSON.stringify({ dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } })),
      file("src/index.js", "import React from 'react'"),
    ];
    expect(detectPreviewTemplate(files)).toBe("react");
    expect(detectPreviewEntry(files)).toBe("/src/index.js");
  });

  it("detects react-ts for TypeScript projects", () => {
    const files = [
      file("package.json", JSON.stringify({ dependencies: { react: "^19.0.0" } })),
      file("src/main.tsx", "import { createRoot } from 'react-dom/client'"),
    ];
    expect(detectPreviewTemplate(files)).toBe("react-ts");
    expect(detectPreviewEntry(files)).toBe("/src/main.tsx");
  });

  it("detects vanilla from a root index.html", () => {
    expect(detectPreviewTemplate([file("index.html", "<h1>hi</h1>")])).toBe("vanilla");
    expect(detectPreviewTemplate([file("index.html", "<h1>hi</h1>"), file("main.ts", "")])).toBe("vanilla-ts");
  });

  it("returns null for non-web projects and tolerates bad JSON", () => {
    expect(detectPreviewTemplate([file("main.py", "print(1)")])).toBeNull();
    expect(detectPreviewTemplate([file("package.json", "{not json"), file("index.html", "")])).toBe("vanilla");
    expect(detectPreviewTemplate([])).toBeNull();
  });

  it("maps files to Sandpack format with caps and skips", () => {
    const files = [file("src/app.js", "code"), file("node_modules/pkg/index.js", "x"), file("img.png", "bin")];
    const map = buildSandpackFiles(files, (f) => f.path.endsWith(".png"));
    expect(map).toEqual({ "/src/app.js": { code: "code" } });

    const many = Array.from({ length: 150 }, (_, i) => file(`f${i}.js`, "x"));
    expect(Object.keys(buildSandpackFiles(many)).length).toBe(100);
  });
});
