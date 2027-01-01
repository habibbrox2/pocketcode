/**
 * In-process cancellation registry for agent runs.
 *
 * `POST /api/agent` awaits the whole run in the same Node process, so the stop
 * route can abort the provider request through an AbortController keyed by
 * run id. The database status remains the cross-process source of truth; the
 * agent loop also polls it, which covers multi-instance deployments where the
 * stop request lands on a different process.
 */

const controllers = new Map<string, AbortController>();
const requested = new Set<string>();

export function registerRunController(runId: string): AbortController {
  const existing = controllers.get(runId);
  if (existing && !existing.signal.aborted) return existing;
  const controller = new AbortController();
  controllers.set(runId, controller);
  if (requested.has(runId)) controller.abort();
  return controller;
}

export function getRunController(runId: string): AbortController | undefined {
  return controllers.get(runId);
}

export function unregisterRunController(runId: string): void {
  controllers.delete(runId);
  requested.delete(runId);
}

export function requestRunCancellation(runId: string): boolean {
  requested.add(runId);
  const controller = controllers.get(runId);
  if (controller && !controller.signal.aborted) {
    controller.abort();
    return true;
  }
  return Boolean(controller);
}

export function isRunCancellationRequested(runId: string, signal?: AbortSignal): boolean {
  return requested.has(runId) || signal?.aborted === true;
}

export function clearRunCancellation(runId: string): void {
  requested.delete(runId);
}

/** Test helper: forget every registered run. */
export function resetRunCancellationRegistry(): void {
  controllers.clear();
  requested.clear();
}
