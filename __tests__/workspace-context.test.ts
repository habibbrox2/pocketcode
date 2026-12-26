import { describe, expect, it } from "vitest";
import { resolveActiveProject } from "@/lib/workspace-context";
import type { ProjectDTO, SessionDTO } from "@/lib/types";

const project: ProjectDTO = {
  id: "p1", name: "Demo", slug: "demo", rootPath: "/workspace/demo",
  description: "", isPinned: false, files: [],
};
const session: SessionDTO = {
  id: "s1", projectId: "p1", providerId: null, title: "New session", model: "",
  systemPrompt: "", maxSteps: 8, status: "idle", createdAt: "t", updatedAt: "t",
};

describe("resolveActiveProject", () => {
  it("returns the project matching the session projectId", () => {
    expect(resolveActiveProject([project], session)?.id).toBe("p1");
  });

  it("returns undefined for a projectless session even when projects exist", () => {
    expect(resolveActiveProject([project], { ...session, projectId: "" })).toBeUndefined();
    expect(resolveActiveProject([project], { ...session, projectId: "missing" })).toBeUndefined();
  });

  it("returns undefined when there is no session", () => {
    expect(resolveActiveProject([project], null)).toBeUndefined();
    expect(resolveActiveProject([project], undefined)).toBeUndefined();
  });
});
