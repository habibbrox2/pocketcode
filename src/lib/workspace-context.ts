import type { ProjectDTO, SessionDTO } from "./types";

/**
 * Resolve the active session's project. Projectless sessions use an empty
 * projectId (Android runtime) and must never fall back to an arbitrary project.
 */
export function resolveActiveProject(
  projects: readonly ProjectDTO[],
  session: SessionDTO | null | undefined,
): ProjectDTO | undefined {
  const projectId = session?.projectId;
  if (!projectId) return undefined;
  return projects.find((project) => project.id === projectId);
}
