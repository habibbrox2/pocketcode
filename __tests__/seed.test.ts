import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("PocketCode seed", () => {
  it("has a seed module file", () => {
    expect(fs.existsSync("src/db/seed.ts")).toBe(true);
  });
});
