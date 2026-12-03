const parsePositiveInteger = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const TRUSTSCAN_SCAN_TIMEOUT_MS = parsePositiveInteger(
  process.env.TRUSTSCAN_SCAN_TIMEOUT_MS,
  12000
);

export const TRUSTSCAN_MAX_CONCURRENT_SCANS = parsePositiveInteger(
  process.env.TRUSTSCAN_MAX_CONCURRENT_SCANS,
  2
);

export const TRUSTSCAN_MAX_OUTBOUND_CONCURRENCY = parsePositiveInteger(
  process.env.TRUSTSCAN_MAX_OUTBOUND_CONCURRENCY,
  8
);

export const TRUSTSCAN_MAX_RESPONSE_BYTES = parsePositiveInteger(
  process.env.TRUSTSCAN_MAX_RESPONSE_BYTES,
  256 * 1024
);

export class TrustScanAbortError extends Error {
  constructor(message = "TrustScan operation aborted") {
    super(message);
    this.name = "AbortError";
    this.code = "ERR_TRUSTSCAN_ABORTED";
  }
}

const getAbortReason = (signal) => {
  const reason = signal?.reason;

  if (
    reason instanceof TrustScanAbortError ||
    reason?.code === "ERR_TRUSTSCAN_ABORTED" ||
    reason?.name === "AbortError"
  ) {
    return reason;
  }

  return new TrustScanAbortError(
    reason?.message || "TrustScan operation aborted"
  );
};

export const createChildAbortController = (parentSignal, timeoutMs) => {
  const controller = new AbortController();

  let timerId;
  let parentAbortHandler;

  const abort = (reason) => {
    if (!controller.signal.aborted) {
      controller.abort(reason instanceof Error ? reason : new TrustScanAbortError());
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      abort(parentSignal.reason);
    } else {
      parentAbortHandler = () => abort(parentSignal.reason);
      parentSignal.addEventListener("abort", parentAbortHandler, { once: true });
    }
  }

  if (!controller.signal.aborted && timeoutMs > 0) {
    timerId = setTimeout(() => {
      abort(new TrustScanAbortError("TrustScan operation timed out"));
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timerId) {
      clearTimeout(timerId);
    }

    if (parentSignal && parentAbortHandler) {
      parentSignal.removeEventListener("abort", parentAbortHandler);
    }
  };

  return { controller, cleanup };
};

export const withTimeout = (promise, timeoutMs, signal) => new Promise((resolve, reject) => {
  let settled = false;
  let timerId;

  const cleanup = () => {
    if (timerId) {
      clearTimeout(timerId);
    }

    signal?.removeEventListener("abort", onAbort);
  };

  const settle = (callback, value) => {
    if (settled) return;
    settled = true;
    cleanup();
    callback(value);
  };

  const onAbort = () => {
    settle(reject, getAbortReason(signal));
  };

  if (signal?.aborted) {
    onAbort();
    return;
  }

  if (timeoutMs > 0) {
    timerId = setTimeout(() => {
      settle(reject, new TrustScanAbortError("Operation timed out"));
    }, timeoutMs);
  }

  signal?.addEventListener("abort", onAbort, { once: true });

  Promise.resolve(promise)
    .then((value) => settle(resolve, value))
    .catch((error) => settle(reject, error));
});

export class AsyncSemaphore {
  #available;
  #active = 0;
  #waiters = [];

  constructor(limit) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error("Semaphore limit must be a positive integer");
    }

    this.#available = limit;
  }

  get activeCount() {
    return this.#active;
  }

  get queuedCount() {
    return this.#waiters.length;
  }

  async acquire(signal) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    if (this.#available > 0) {
      this.#available -= 1;
      this.#active += 1;
      return this.#createRelease();
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        signal,
        onAbort: null,
        settled: false
      };

      const removeWaiter = () => {
        const index = this.#waiters.indexOf(waiter);
        if (index >= 0) {
          this.#waiters.splice(index, 1);
        }
      };

      const rejectWaiter = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        removeWaiter();
        signal?.removeEventListener("abort", waiter.onAbort);
        reject(getAbortReason(signal));
      };

      waiter.onAbort = rejectWaiter;

      this.#waiters.push(waiter);

      if (signal?.aborted) {
        rejectWaiter();
        return;
      }

      signal?.addEventListener("abort", waiter.onAbort, { once: true });
    });
  }

  #createRelease() {
    let released = false;

    return () => {
      if (released) return;
      released = true;

      const next = this.#takeNextWaiter();
      if (next) {
        next.settled = true;
        next.signal?.removeEventListener("abort", next.onAbort);
        next.resolve(this.#createRelease());
        return;
      }

      this.#active -= 1;
      this.#available += 1;
    };
  }

  #takeNextWaiter() {
    while (this.#waiters.length > 0) {
      const waiter = this.#waiters.shift();

      if (waiter.settled || waiter.signal?.aborted) {
        waiter.settled = true;
        waiter.signal?.removeEventListener("abort", waiter.onAbort);
        if (!waiter.signal?.aborted) {
          waiter.reject(new TrustScanAbortError());
        }
        continue;
      }

      return waiter;
    }

    return null;
  }

  release() {
    const next = this.#takeNextWaiter();

    if (next) {
      next.settled = true;
      next.signal?.removeEventListener("abort", next.onAbort);
      next.resolve(this.#createRelease());
      return;
    }

    if (this.#active === 0) {
      return;
    }

    this.#active -= 1;
    this.#available += 1;
  }
}

export const outboundSemaphore = new AsyncSemaphore(
  TRUSTSCAN_MAX_OUTBOUND_CONCURRENCY
);

export const withOutboundSlot = async (operation, signal) => {
  const release = await outboundSemaphore.acquire(signal);

  try {
    return await operation();
  } finally {
    release();
  }
};

const readChunkWithAbort = async (reader, signal) => {
  if (signal?.aborted) {
    const reason = getAbortReason(signal);
    await reader.cancel(reason).catch(() => {});
    throw reason;
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };

    const onAbort = () => {
      const reason = getAbortReason(signal);
      reader.cancel(reason).catch(() => {});
      settle(reject, reason);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    reader.read().then(
      (result) => settle(resolve, result),
      (error) => settle(reject, error)
    );
  });
};

export const readResponseTextWithLimit = async (
  response,
  maxBytes = TRUSTSCAN_MAX_RESPONSE_BYTES,
  signal
) => {
  if (signal?.aborted) {
    throw getAbortReason(signal);
  }

  const contentLength = Number.parseInt(response.headers?.get?.("content-length") || "", 10);

  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await Promise.resolve(response.body?.cancel?.()).catch(() => {});
    throw new Error("Response exceeds TrustScan response size limit");
  }

  if (!response.body?.getReader) {
    if (typeof response.text === "function") {
      const text = await withTimeout(response.text(), 0, signal);
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error("Response exceeds TrustScan response size limit");
      }
      return text;
    }

    if (typeof response.json === "function") {
      const payload = await withTimeout(response.json(), 0, signal);
      const text = JSON.stringify(payload);
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error("Response exceeds TrustScan response size limit");
      }
      return text;
    }

    return "";
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await readChunkWithAbort(reader, signal);

      if (done) break;

      totalBytes += value.byteLength;

      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("Response exceeds TrustScan response size limit");
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(merged);
};

export const fetchJsonWithBounds = async (
  url,
  options = {},
  {
    signal,
    timeoutMs,
    maxResponseBytes = TRUSTSCAN_MAX_RESPONSE_BYTES
  } = {}
) => {
  const { controller, cleanup } = createChildAbortController(signal, timeoutMs);

  try {
    return await withOutboundSlot(async () => {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });

      const text = await readResponseTextWithLimit(
        response,
        maxResponseBytes,
        controller.signal
      );

      return {
        ok: response.ok,
        status: response.status,
        json: async () => JSON.parse(text)
      };
    }, controller.signal);
  } finally {
    cleanup();
  }
};
