import { describe, expect, it, vi } from "vitest";
import {
  AsyncSemaphore,
  createChildAbortController,
  fetchJsonWithBounds,
  readResponseTextWithLimit,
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

  it("bounds concurrent work and reports the real active count", async () => {
    const semaphore = new AsyncSemaphore(1);
    let active = 0;
    let peak = 0;

    const work = async (delayMs) => {
      const release = await semaphore.acquire();
      active += 1;
      peak = Math.max(peak, active);
      expect(semaphore.activeCount).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, delayMs));

      active -= 1;
      release();
    };

    const promise = Promise.all([work(20), work(20), work(20)]);

    expect(semaphore.activeCount).toBe(1);
    expect(semaphore.queuedCount).toBe(2);

    await promise;

    expect(peak).toBe(1);
    expect(semaphore.activeCount).toBe(0);
    expect(semaphore.queuedCount).toBe(0);
  });

  it("aborts a waiter before it acquires a slot", async () => {
    const semaphore = new AsyncSemaphore(1);
    const release = await semaphore.acquire();
    const controller = new AbortController();

    const queued = semaphore.acquire(controller.signal);
    controller.abort(new TrustScanAbortError("queued cancellation"));

    await expect(queued).rejects.toMatchObject({
      code: "ERR_TRUSTSCAN_ABORTED"
    });

    expect(semaphore.activeCount).toBe(1);
    expect(semaphore.queuedCount).toBe(0);

    release();
    expect(semaphore.activeCount).toBe(0);
  });

  it("handles release racing with queued cancellation without exceeding capacity", async () => {
    const semaphore = new AsyncSemaphore(1);
    const release = await semaphore.acquire();
    const controller = new AbortController();

    const queued = semaphore.acquire(controller.signal);

    release();
    controller.abort(new TrustScanAbortError("cancelled after release"));

    await expect(queued).resolves.toBeTypeOf("function");

    const queuedRelease = await queued;
    expect(semaphore.activeCount).toBe(1);

    queuedRelease();
    queuedRelease();

    expect(semaphore.activeCount).toBe(0);
    expect(semaphore.queuedCount).toBe(0);

    const nextRelease = await semaphore.acquire();
    expect(semaphore.activeCount).toBe(1);
    nextRelease();
    expect(semaphore.activeCount).toBe(0);
  });

  it("does not let repeated release increase capacity", async () => {
    const semaphore = new AsyncSemaphore(1);
    const release = await semaphore.acquire();

    release();
    release();

    const first = await semaphore.acquire();
    expect(semaphore.activeCount).toBe(1);

    const secondAcquire = semaphore.acquire();
    let settled = false;
    secondAcquire.then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    first();
    await secondAcquire;

    expect(semaphore.activeCount).toBe(1);
  });

  it("holds the outbound slot until a response body is fully consumed", async () => {
    const semaphore = new AsyncSemaphore(1);
    const firstReader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode("first") })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn()
    };
    const secondReader = {
      read: vi.fn().mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn()
    };

    let activeBodies = 0;
    let peakBodies = 0;

    const run = async (reader, delayMs = 0) => {
      const release = await semaphore.acquire();
      activeBodies += 1;
      peakBodies = Math.max(peakBodies, activeBodies);

      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await reader.read();
      activeBodies -= 1;
      release();
    };

    const first = run(firstReader, 20);
    const second = run(secondReader);

    await Promise.all([first, second]);

    expect(peakBodies).toBe(1);
    expect(firstReader.read).toHaveBeenCalled();
    expect(secondReader.read).toHaveBeenCalled();
  });

  it("aborts response-body reading and cancels the reader", async () => {
    const controller = new AbortController();
    let readPending = true;

    const reader = {
      read: vi.fn(() => new Promise(() => {})),
      cancel: vi.fn().mockImplementation(async () => {
        readPending = false;
      }),
      releaseLock: vi.fn()
    };

    const response = {
      headers: { get: () => null },
      body: { getReader: () => reader }
    };

    const promise = readResponseTextWithLimit(response, 1024, controller.signal);

    controller.abort(new TrustScanAbortError("body cancelled"));

    await expect(promise).rejects.toMatchObject({
      code: "ERR_TRUSTSCAN_ABORTED"
    });

    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(readPending).toBe(false);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });


  it("keeps all eight outbound permits occupied while response bodies stall", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () => new Promise(() => {}),
          cancel: vi.fn().mockResolvedValue(undefined),
          releaseLock: vi.fn()
        })
      }
    }));

    vi.stubGlobal("fetch", fetchMock);

    const stalled = Array.from({ length: 8 }, () =>
      fetchJsonWithBounds("https://example.test", {}, {
        signal: controller.signal,
        timeoutMs: 1000
      })
    );

    await Promise.resolve();
    await Promise.resolve();

    const ninth = fetchJsonWithBounds("https://example.test", {}, {
      signal: controller.signal,
      timeoutMs: 20
    });

    await expect(ninth).rejects.toMatchObject({
      code: "ERR_TRUSTSCAN_ABORTED"
    });

    expect(fetchMock).toHaveBeenCalledTimes(8);

    controller.abort(new TrustScanAbortError("cancel stalled bodies"));

    await Promise.allSettled(stalled);
    vi.unstubAllGlobals();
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
