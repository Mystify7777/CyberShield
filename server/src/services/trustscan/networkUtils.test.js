import { describe, expect, it, vi } from "vitest";
import {
  AsyncSemaphore,
  createChildAbortController,
  fetchJsonWithBounds,
  TrustScanAbortError,
  withTimeout
} from "./networkUtils.js";

describe("TrustScan network bounds", () => {
  it("rejects a timed-out operation with the TrustScan abort error", async () => {
    await expect(
      withTimeout(new Promise(() => {}), 10)
    ).rejects.toMatchObject({
      name: "AbortError",
      code: "ERR_TRUSTSCAN_ABORTED"
    });
  });

  it("propagates a parent abort to child operations", async () => {
    const parent = new AbortController();
    const { controller, cleanup } = createChildAbortController(parent.signal, 1000);

    parent.abort(new TrustScanAbortError("parent cancelled"));

    expect(controller.signal.aborted).toBe(true);
    expect(controller.signal.reason).toBeInstanceOf(TrustScanAbortError);

    cleanup();
  });

  it("bounds concurrent work with the semaphore", async () => {
    const semaphore = new AsyncSemaphore(1);
    let active = 0;
    let peak = 0;

    const work = async (delayMs) => {
      const release = await semaphore.acquire();
      active += 1;
      peak = Math.max(peak, active);

      await new Promise((resolve) => setTimeout(resolve, delayMs));

      active -= 1;
      release();
    };

    await Promise.all([work(20), work(20), work(20)]);

    expect(peak).toBe(1);
  });

  it("rejects oversized fetch responses before JSON parsing", async () => {
    const payload = new TextEncoder().encode("0123456789");
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: payload })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn()
    };

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: () => null
      },
      body: {
        getReader: () => reader
      }
    }));

    await expect(
      fetchJsonWithBounds("https://example.test", {}, {
        timeoutMs: 1000,
        maxResponseBytes: 5
      })
    ).rejects.toThrow("Response exceeds TrustScan response size limit");

    expect(reader.cancel).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
