import { beforeEach, describe, expect, it, vi } from "vitest";

const chain = vi.hoisted(() => {
  const limit = vi.fn();
  const orderBy = vi.fn(() => ({ limit }));
  const from = vi.fn(() => ({ orderBy }));
  const select = vi.fn(() => ({ from }));
  return { limit, orderBy, from, select };
});

vi.mock("@/db", () => ({ db: { select: chain.select } }));

import { ensureSeed } from "@/db/seed";

beforeEach(() => {
  chain.select.mockClear();
  chain.from.mockClear();
  chain.orderBy.mockClear();
  chain.limit.mockReset();
});

describe("ensureSeed", () => {
  it("returns the oldest project when one exists (no demo data is invented)", async () => {
    const project = { id: "p1", name: "Real project" };
    chain.limit.mockResolvedValue([project]);

    await expect(ensureSeed()).resolves.toBe(project);
    expect(chain.select).toHaveBeenCalledTimes(1);
    expect(chain.limit).toHaveBeenCalledWith(1);
  });

  it("returns null on a fresh install instead of fabricating a demo project", async () => {
    chain.limit.mockResolvedValue([]);

    await expect(ensureSeed()).resolves.toBeNull();
  });
});
