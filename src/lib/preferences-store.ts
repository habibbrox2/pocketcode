import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appPreferences } from "@/db/schema";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences, type AppPreferences } from "./app-preferences";

export async function getAppPreferences(): Promise<AppPreferences> {
  const [row] = await db.select().from(appPreferences).where(eq(appPreferences.id, "default")).limit(1);
  return row ? sanitizePreferences(row.values, DEFAULT_APP_PREFERENCES) : DEFAULT_APP_PREFERENCES;
}

export async function updateAppPreferences(input: Record<string, unknown>) {
  const current = await getAppPreferences();
  const values = sanitizePreferences(input, current) satisfies AppPreferences;
  await db.insert(appPreferences).values({ id: "default", values: values as unknown as Record<string, unknown>, updatedAt: new Date() }).onConflictDoUpdate({
    target: appPreferences.id,
    set: { values: values as unknown as Record<string, unknown>, updatedAt: new Date() },
  });
  return values;
}
