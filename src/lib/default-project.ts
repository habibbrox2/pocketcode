/**
 * Default project auto-creation.
 *
 * Chat (especially Assistant mode, which is plain conversation with no
 * file tools) must be usable with an empty project list. Previously the
 * workspace blocked the whole UI behind a manual "Create your first
 * project" screen whenever no project existed, so new users — and anyone
 * who deleted their last project — couldn't chat at all. The workspace now
 * creates this default project automatically on load; the manual screen
 * remains only as a fallback if creation fails.
 */

export const DEFAULT_PROJECT_NAME = "My project";

export const DEFAULT_PROJECT_DESCRIPTION =
  "Default workspace created so you can start chatting right away. Rename it, or create more projects anytime.";

/** True when the workspace should auto-create the default project. */
export function shouldAutoCreateDefaultProject(projectsCount: number, attempted: boolean): boolean {
  return projectsCount === 0 && !attempted;
}

/** localStorage key remembering the auto-created backing project id. */
export const DEFAULT_PROJECT_STORAGE_KEY = "pocketcode.defaultProjectId";

/**
 * Standalone chatbot mode: the auto-created default project is the ONLY
 * project, and the user never created or selected a real one. The
 * workspace renders a chatbot-only UI (no tabs, no project picker) in
 * this mode — chat works with no project setup at all.
 */
export function isStandaloneChatMode(
  projects: Array<{ id: string }>,
  defaultProjectId: string | null,
): boolean {
  return Boolean(defaultProjectId) && projects.length === 1 && projects[0].id === defaultProjectId;
}
