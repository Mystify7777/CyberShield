import http from "http";
import https from "https";
import {
  withOutboundSlot,
  withTimeout
} from "./networkUtils.js";
import {
  createPinnedLookup,
  validateTarget
} from "./urlUtils.js";

const HEADER_TIMEOUT_MS = 7000;
const MAX_REDIRECTS = 5;

const headerWeights = {
  "content-security-policy": { key: "CSP", impact: -10, label: "Content-Security-Policy" },
  "strict-transport-security": { key: "HSTS", impact: -8, label: "Strict-Transport-Security" },
  "x-frame-options": { key: "XFO", impact: -6, label: "X-Frame-Options" },
  "referrer-policy": { key: "Referrer-Policy", impact: -3, label: "Referrer-Policy" },
  "x-content-type-options": { key: "XCTO", impact: -5, label: "X-Content-Type-Options" },
  "permissions-policy": { key: "Permissions-Policy", impact: 0, label: "Permissions-Policy" }
};

const requestHeaders = async (method, target, redirectCount = 0, signal) => {
  const client = target.protocol === "http:" ? http : https;

  const response = await withOutboundSlot(
    () => new Promise((resolve, reject) => {
      let settled = false;
      let abortRequest;

      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", abortRequest);
        callback(value);
      };

      const request = client.request(
        {
          method,
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          lookup: createPinnedLookup(target),
          rejectUnauthorized: false,
          servername: target.hostname,
          timeout: HEADER_TIMEOUT_MS
        },
        (response) => {
          const statusCode = response.statusCode ?? 0;
          const location = response.headers.location;

          // TrustScan only needs response headers. Destroy the response as soon
          // as they are captured so the outbound permit never covers an
          // unbounded response body.
          response.destroy();

          finish(resolve, {
            statusCode,
            headers: response.headers,
            location
          });
        }
      );

      abortRequest = () => {
        request.destroy(signal?.reason instanceof Error
          ? signal.reason
          : new Error("Header request aborted"));
      };

      if (signal?.aborted) {
        abortRequest();
        return;
      }

      signal?.addEventListener("abort", abortRequest, { once: true });

      request.on("timeout", () => {
        request.destroy(new Error("Header request timed out"));
      });

      request.on("error", (error) => {
        finish(reject, error);
      });

      request.end();
    }),
    signal
  );

  if (response.statusCode >= 300 && response.statusCode < 400 && response.location) {
    if (redirectCount >= MAX_REDIRECTS) {
      const error = new Error("Too many redirects");
      error.code = "ERR_TOO_MANY_REDIRECTS";
      throw error;
    }

    const nextUrl = new URL(response.location, target.url).toString();
    let nextTarget;

    try {
      nextTarget = await validateTarget(nextUrl);
    } catch (error) {
      error.code = "ERR_UNSAFE_TARGET";
      throw error;
    }

    return requestHeaders(method, nextTarget, redirectCount + 1, signal);
  }

  return response;
};

const extractHeaderReport = (responseHeaders) => {
  const present = [];
  const missing = [];

  const hasHeader = (headerName) => {
    if (!responseHeaders) return false;

    if (typeof responseHeaders.get === "function") {
      return Boolean(responseHeaders.get(headerName));
    }

    const value = responseHeaders[headerName] || responseHeaders[headerName.toLowerCase()];
    return Boolean(value);
  };

  Object.entries(headerWeights).forEach(([headerName, meta]) => {
    if (hasHeader(headerName)) {
      present.push(meta.key);
    } else if (meta.impact < 0) {
      missing.push(meta.key);
    }
  });

  const scoreDelta = present.reduce((sum, headerKey) => {
    if (headerKey === "CSP") return sum + 4;
    if (headerKey === "HSTS") return sum + 3;
    if (headerKey === "XFO") return sum + 2;
    if (headerKey === "XCTO") return sum + 2;
    if (headerKey === "Referrer-Policy") return sum + 1;
    return sum;
  }, 0) + missing.reduce((sum, headerKey) => {
    if (headerKey === "CSP") return sum - 10;
    if (headerKey === "HSTS") return sum - 8;
    if (headerKey === "XFO") return sum - 6;
    if (headerKey === "XCTO") return sum - 5;
    if (headerKey === "Referrer-Policy") return sum - 3;
    return sum;
  }, 0);

  const majorPresent = ["CSP", "HSTS", "XFO"].every((headerKey) => present.includes(headerKey));

  let grade = "Weak";
  if (missing.length === 0 && majorPresent) {
    grade = "Strong";
  } else if (missing.length <= 1) {
    grade = "Good";
  } else if (missing.length <= 3) {
    grade = "Weak";
  } else {
    grade = "Poor";
  }

  return {
    present,
    missing,
    scoreDelta: Math.max(-30, Math.min(10, scoreDelta)),
    grade
  };
};

export const checkSecurityHeaders = async (rawUrl, signal) => {
  try {
    const target = await withTimeout(
      validateTarget(rawUrl),
      HEADER_TIMEOUT_MS,
      signal
    );

    let response;

    try {
      response = await requestHeaders("HEAD", target, 0, signal);
    } catch (error) {
      // A failed HEAD request must not trigger a second network path when the
      // failure is a redirect-validation or redirect-limit rejection. Doing
      // so would replay the rejected redirect chain with GET.
      if (
        error?.code === "ERR_UNSAFE_TARGET" ||
        error?.code === "ERR_TOO_MANY_REDIRECTS"
      ) {
        throw error;
      }

      response = null;
    }

    if (!response || response.statusCode === 405) {
      response = await requestHeaders("GET", target, 0, signal);
    }

    const report = extractHeaderReport(response.headers);

    return {
      ...report,
      statusCode: response.statusCode ?? null,
      checkedUrl: target.url,
      reason: "success"
    };
  } catch (error) {
    return {
      present: [],
      missing: ["CSP", "HSTS", "XFO", "Referrer-Policy", "XCTO"],
      scoreDelta: -25,
      grade: "Poor",
      statusCode: null,
      checkedUrl: null,
      error: error.message || "Header check failed",
      reason: error?.code === "ERR_TRUSTSCAN_ABORTED" ||
        error?.name === "AbortError" ||
        /timed out/i.test(error?.message || "")
        ? "timeout"
        : "network_error"
    };
  }
};
