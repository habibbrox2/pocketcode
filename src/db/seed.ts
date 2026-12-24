import { asc } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "./schema";

/**
 * There is intentionally NO default/demo project. A fresh install starts with
 * zero projects and the user creates their first project from the UI.
 * Returns the oldest existing project, or null when none exists yet.
 */
export async function ensureSeed() {
  const [first] = await db.select().from(projects).orderBy(asc(projects.createdAt)).limit(1);
  return first ?? null;
}
