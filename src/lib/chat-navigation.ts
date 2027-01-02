import type { SessionDTO } from "./types";

/**
 * Pure helpers for the app navigation drawer: chat search filtering and
 * the Today / Previous 7 days / Older grouping used by ChatGPT-, Gemini-
 * and Grok-style history lists. Kept out of the component tree so the
 * behavior is unit-testable.
 */

export type SessionGroup = { label: string; items: SessionDTO[] };

/** Case-insensitive filter over chat title and model name. Empty query returns all. */
export function filterSessions(sessions: SessionDTO[], query: string): SessionDTO[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sessions;
  return sessions.filter((session) =>
    `${session.title} ${session.model}`.toLowerCase().includes(needle));
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Group chats by recency, preserving the input order (newest first from
 * the server) inside each group. Buckets:
 * - "Today": updated on the current local calendar day
 * - "Previous 7 days": before today, within the last 7×24h
 * - "Older": everything else (including unparseable dates)
 * Empty groups are omitted.
 */
export function groupSessionsByRecency(sessions: SessionDTO[], now: Date = new Date()): SessionGroup[] {
  const todayStart = startOfLocalDay(now);
  const weekStart = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const groups: SessionGroup[] = [
    { label: "Today", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Older", items: [] },
  ];
  for (const session of sessions) {
    const updated = Date.parse(session.updatedAt);
    if (Number.isFinite(updated) && updated >= todayStart) groups[0].items.push(session);
    else if (Number.isFinite(updated) && updated >= weekStart) groups[1].items.push(session);
    else groups[2].items.push(session);
  }
  return groups.filter((group) => group.items.length > 0);
}

/**
 * True when the session is a brand-new, untouched chat (idle, no
 * messages yet). "New chat" actions reuse it instead of stacking up
 * empty conversations — the behavior in mainstream chat apps.
 */
export function isFreshEmptySession(session: Pick<SessionDTO, "status" | "messages"> | null | undefined): boolean {
  return Boolean(session) && session?.status === "idle" && !(session.messages?.length);
}
