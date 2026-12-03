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
    settle(reject, signal.reason instanceof Error
      ? signal.reason
      : new TrustScanAbortError());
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
  #waiters = [];

  constructor(limit) {
    this.#available = limit;
  }

  get activeCount() {
    return this.#waiters.length === 0 ? 0 : undefined;
  }

  async acquire(signal) {
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new TrustScanAbortError();
    }

    if (this.#available > 0) {
      this.#available -= 1;
      return () => this.release();
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        signal,
        onAbort: null
      };

      const removeWaiter = () => {
        const index = this.#waiters.indexOf(waiter);
        if (index >= 0) {
          this.#waiters.splice(index, 1);
        }
      };

      waiter.onAbort = () => {
        removeWaiter();
        reject(signal.reason instanceof Error
          ? signal.reason
          : new TrustScanAbortError());
      };

      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      this.#waiters.push(waiter);
    });
  }

  release() {
    const next = this.#waiters.shift();

    if (!next) {
      this.#available += 1;
      return;
    }

    next.signal?.removeEventListener("abort", next.onAbort);
    next.resolve(() => this.release());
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

export const readResponseTextWithLimit = async (
  response,
  maxBytes = TRUSTSCAN_MAX_RESPONSE_BYTES
) => {
  const contentLength = Number.parseInt(response.headers?.get?.("content-length") || "", 10);

  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("Response exceeds TrustScan response size limit");
  }

  if (!response.body?.getReader) {
    if (typeof response.text === "function") {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error("Response exceeds TrustScan response size limit");
      }
      return text;
    }

    if (typeof response.json === "function") {
      const payload = await response.json();
      const text = JSON.stringify(payload);
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error("Response exceeds TrustScan response size limit");
      }
      return text;
    }

    throw new Error("Response body is unavailable");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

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
    const response = await withOutboundSlot(
      () => fetch(url, {
        ...options,
        signal: controller.signal
      }),
      controller.signal
    );

    if (!response.ok) {
      return response;
    }

    const text = await readResponseTextWithLimit(response, maxResponseBytes);

    return {
      ok: response.ok,
      status: response.status,
      json: async () => JSON.parse(text)
    };
  } finally {
    cleanup();
  }
};
