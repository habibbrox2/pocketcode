import { beforeEach, describe, expect, it } from "vitest";
import {
  clearRunCancellation,
  getRunController,
  isRunCancellationRequested,
  registerRunController,
  requestRunCancellation,
  resetRunCancellationRegistry,
  unregisterRunController,
} from "@/lib/run-cancellation";

beforeEach(() => {
  resetRunCancellationRegistry();
});

describe("run cancellation registry", () => {
  it("registers one live controller per run and returns it consistently", () => {
    const first = registerRunController("run-1");
    const second = registerRunController("run-1");
    expect(second).toBe(first);
    expect(first.signal.aborted).toBe(false);
    expect(getRunController("run-1")).toBe(first);
  });

  it("aborts the live controller when cancellation is requested", () => {
    const controller = registerRunController("run-2");
    expect(requestRunCancellation("run-2")).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    expect(isRunCancellationRequested("run-2")).toBe(true);
    expect(isRunCancellationRequested("run-2", controller.signal)).toBe(true);
  });

  it("remembers a stop requested before the run registers (race-safe)", () => {
    expect(requestRunCancellation("run-3")).toBe(false); // no live controller yet
    const controller = registerRunController("run-3");
    expect(controller.signal.aborted).toBe(true);
    expect(isRunCancellationRequested("run-3", controller.signal)).toBe(true);
  });

  it("unregister forgets both the controller and the request", () => {
    registerRunController("run-4");
    requestRunCancellation("run-4");
    unregisterRunController("run-4");
    expect(getRunController("run-4")).toBeUndefined();
    expect(isRunCancellationRequested("run-4")).toBe(false);
    // A fresh registration after unregister starts un-aborted (retry path).
    expect(registerRunController("run-4").signal.aborted).toBe(false);
  });

  it("clearRunCancellation resets the request without dropping the controller", () => {
    const controller = registerRunController("run-5");
    requestRunCancellation("run-5");
    expect(controller.signal.aborted).toBe(true);
    clearRunCancellation("run-5");
    expect(isRunCancellationRequested("run-5")).toBe(false);
    // The already-aborted signal stays aborted; a retry re-registers fresh.
    unregisterRunController("run-5");
    expect(registerRunController("run-5").signal.aborted).toBe(false);
  });

  it("re-registering after abort creates a fresh controller", () => {
    const first = registerRunController("run-6");
    first.abort();
    const second = registerRunController("run-6");
    expect(second).not.toBe(first);
    expect(second.signal.aborted).toBe(false);
  });

  it("keeps runs independent", () => {
    registerRunController("run-a");
    registerRunController("run-b");
    requestRunCancellation("run-a");
    expect(isRunCancellationRequested("run-a")).toBe(true);
    expect(isRunCancellationRequested("run-b")).toBe(false);
  });
});
