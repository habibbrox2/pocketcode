import { describe, expect, it } from "vitest";
import { projectFiles, projects } from "../src/db/schema";

describe("PocketCode database schema", () => {
  it("exports project tables", () => {
    expect(projects).toBeDefined();
    expect(projectFiles).toBeDefined();
  });
});
