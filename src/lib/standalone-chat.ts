/**
 * Standalone (project-less) chat sessions.
 *
 * Sessions are stored with `projectId = null` — the same sessions table,
 * different storage method: no project row is created, needed, or shown.
 * Bootstrap creates such a session when the account has zero projects, and
 * the workspace renders a chatbot-only UI (no tabs, no project picker)
 * while one is active. Chat history, messages, and runs work exactly like
 * project sessions; file/sandbox tools are simply unavailable without a
 * project (enforced server-side in lib/agent.ts).
 */
import type { ProjectDTO, SessionDTO } from "./types";

/** True when the active session is a project-less standalone chat with no projects at all. */
export function isStandaloneChatSession(
  session: SessionDTO | null | undefined,
  projects: Array<unknown>,
): boolean {
  return Boolean(session) && !session?.projectId && projects.length === 0;
}

/**
 * Placeholder project passed to ChatView in standalone mode: the context
 * picker is hidden and there are no project files to attach or pick.
 */
export const STANDALONE_EMPTY_PROJECT: ProjectDTO = {
  id: "",
  name: "",
  slug: "",
  rootPath: "",
  description: "",
  isPinned: false,
  files: [],
};
