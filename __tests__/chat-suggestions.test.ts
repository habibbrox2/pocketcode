import { describe, expect, it } from "vitest";
import { DEFAULT_SUGGESTIONS, buildChatSuggestions } from "@/lib/chat-suggestions";
import { EMPTY_SUGGESTION_USAGE } from "@/lib/suggestion-usage";
import type { ProjectDTO, SessionDTO } from "@/lib/types";

const project: ProjectDTO = {
  id: "p1", name: "Demo", slug: "demo", rootPath: "/workspace/demo",
  description: "", isPinned: false, files: [],
};
const session: SessionDTO = {
  id: "s1", projectId: "p1", providerId: null, title: "New session", model: "",
  systemPrompt: "", maxSteps: 8, status: "idle", createdAt: "t", updatedAt: "t",
};

function file(path: string, updatedAt: string, projectId = "p1") {
  return { id: path, projectId, path, content: "", updatedAt };
}

describe("buildChatSuggestions", () => {
  it("returns the three defaults for an empty project/session with no usage", () => {
    const suggestions = buildChatSuggestions({ project, session, usage: EMPTY_SUGGESTION_USAGE });
    expect(suggestions).toHaveLength(3);
    expect(suggestions.map(({ label, prompt }) => ({ label, prompt }))).toEqual(
      DEFAULT_SUGGESTIONS.map(({ label, prompt }) => ({ label, prompt })),
    );
    expect(suggestions.every((suggestion) => suggestion.source === "default")).toBe(true);
  });

  it("uses the most recently updated project file as the focus", () => {
    const withFiles: ProjectDTO = {
      ...project,
      files: [file("src/old.ts", "2026-01-01T00:00:00.000Z"), file("src/new.ts", "2026-02-01T00:00:00.000Z")],
    };
    const suggestions = buildChatSuggestions({ project: withFiles, session, usage: EMPTY_SUGGESTION_USAGE });
    expect(suggestions[0].label).toBe("Review src/new.ts");
    expect(suggestions[0].prompt).toContain("src/new.ts");
    expect(suggestions[0].prompt).toContain("Demo");
    expect(suggestions[0].source).toBe("project");
  });

  it("breaks focus-file ties by path ascending", () => {
    const withTies: ProjectDTO = {
      ...project,
      files: [file("src/b.ts", "2026-02-01T00:00:00.000Z"), file("src/a.ts", "2026-02-01T00:00:00.000Z")],
    };
    const suggestions = buildChatSuggestions({ project: withTies, session, usage: EMPTY_SUGGESTION_USAGE });
    expect(suggestions[0].label).toBe("Review src/a.ts");
    expect(suggestions[0].source).toBe("project");
  });

  it("adds a description-based next-step suggestion", () => {
    const withDescription: ProjectDTO = { ...project, description: "  A tiny mobile coding harness.  " };
    const suggestions = buildChatSuggestions({ project: withDescription, session, usage: EMPTY_SUGGESTION_USAGE });
    expect(suggestions[0].label).toBe("Plan next step for Demo");
    expect(suggestions[0].prompt).toContain("A tiny mobile coding harness.");
    expect(suggestions[0].source).toBe("project");
  });

  it("adds a session continuation suggestion only for meaningful titles", () => {
    const meaningful: SessionDTO = { ...session, title: "Refactor auth flow" };
    const withMeaningful = buildChatSuggestions({ project, session: meaningful, usage: EMPTY_SUGGESTION_USAGE });
    expect(withMeaningful[0].label).toBe("Continue Refactor auth flow");
    expect(withMeaningful[0].prompt).toContain("Refactor auth flow");
    expect(withMeaningful[0].prompt).toContain("Demo");
    expect(withMeaningful[0].source).toBe("session");

    const withDefaultTitle = buildChatSuggestions({ project, session, usage: EMPTY_SUGGESTION_USAGE });
    expect(withDefaultTitle.map((suggestion) => suggestion.source)).toEqual(["default", "default", "default"]);
  });

  it("uses recent clicks and prompts only from the current project and puts the newest first", () => {
    const usage = {
      clicks: [
        { label: "Older click", prompt: "Old click prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" },
        { label: "Other project", prompt: "Ignore me", projectId: "p2", at: "2026-12-31T00:00:00.000Z" },
      ],
      prompts: [
        { text: "Newer prompt", projectId: "p1", at: "2026-02-01T00:00:00.000Z" },
      ],
    };
    const suggestions = buildChatSuggestions({ project, session, usage });
    expect(suggestions[0]).toEqual({ label: "Again: Newer prompt", prompt: "Newer prompt", source: "recent" });

    const clickOnly = buildChatSuggestions({
      project,
      session,
      usage: {
        prompts: [],
        clicks: [{ label: "Older click", prompt: "Old click prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    expect(clickOnly[0]).toEqual({ label: "Again: Older click", prompt: "Old click prompt", source: "recent" });

    const longLabel = "x".repeat(50);
    const longSuggestion = buildChatSuggestions({
      project,
      session,
      usage: {
        prompts: [],
        clicks: [{ label: longLabel, prompt: "Long label prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    expect(longSuggestion[0].label).toBe(`Again: ${"x".repeat(39)}…`);
  });

  it("applies keyword intents from recent usage to the focus-file suggestion", () => {
    const withFile: ProjectDTO = { ...project, files: [file("src/app.ts", "2026-01-01T00:00:00.000Z")] };
    const tests = buildChatSuggestions({
      project: withFile,
      session,
      usage: {
        clicks: [],
        prompts: [{ text: "add unit tests", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    expect(tests.map((suggestion) => suggestion.label)).toContain("Add tests for src/app.ts");

    const fixes = buildChatSuggestions({
      project: withFile,
      session,
      usage: {
        clicks: [],
        prompts: [{ text: "fix the bug", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      },
    });
    expect(fixes.map((suggestion) => suggestion.label)).toContain("Fix issues in src/app.ts");
  });

  it("returns the three defaults when there is no project", () => {
    const projectless: SessionDTO = { ...session, projectId: "" };
    const suggestions = buildChatSuggestions({ session: projectless, usage: EMPTY_SUGGESTION_USAGE });
    expect(suggestions).toHaveLength(3);
    expect(suggestions.map(({ label, prompt }) => ({ label, prompt }))).toEqual(
      DEFAULT_SUGGESTIONS.map(({ label, prompt }) => ({ label, prompt })),
    );
  });

  it("uses projectless recent usage and a projectless session continuation", () => {
    const projectless: SessionDTO = { ...session, projectId: "", title: "Refactor auth flow" };
    const suggestions = buildChatSuggestions({
      session: projectless,
      usage: {
        clicks: [],
        prompts: [{ text: "Explain this error", projectId: "", at: "2026-02-01T00:00:00.000Z" }],
      },
    });
    expect(suggestions).toHaveLength(3);
    expect(suggestions[0]).toEqual({ label: "Again: Explain this error", prompt: "Explain this error", source: "recent" });
    expect(suggestions[1].label).toBe("Continue Refactor auth flow");
    expect(suggestions[1].prompt).not.toContain("project");
    expect(suggestions[2].source).toBe("default");
    expect(new Set(suggestions.map((suggestion) => suggestion.label)).size).toBe(3);
  });

  it("always returns 3 unique suggestions", () => {
    const richProject: ProjectDTO = {
      ...project,
      description: "Rich project description",
      files: [file("src/app.ts", "2026-01-01T00:00:00.000Z")],
    };
    const richSession: SessionDTO = { ...session, title: "Refactor auth flow" };
    const usage = {
      clicks: [{ label: "Recent click", prompt: "Recent click prompt", projectId: "p1", at: "2026-02-01T00:00:00.000Z" }],
      prompts: [{ text: "recent prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
    };
    const suggestions = buildChatSuggestions({ project: richProject, session: richSession, usage });
    expect(suggestions).toHaveLength(3);
    const keys = suggestions.map(
      (suggestion) => `${suggestion.label.trim().toLowerCase()}\n${suggestion.prompt.trim().toLowerCase()}`,
    );
    expect(new Set(keys).size).toBe(3);
  });
});
