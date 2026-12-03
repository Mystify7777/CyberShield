import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  httpRequest: vi.fn(),
  httpsRequest: vi.fn(),
  validateTarget: vi.fn(),
  createPinnedLookup: vi.fn()
}));

vi.mock("http", () => ({
  default: {
    request: mocks.httpRequest
  }
}));

vi.mock("https", () => ({
  default: {
    request: mocks.httpsRequest
  }
}));

vi.mock("../../src/services/trustscan/urlUtils.js", () => ({
  validateTarget: mocks.validateTarget,
  createPinnedLookup: mocks.createPinnedLookup
}));

import { checkSecurityHeaders } from "../../src/services/trustscan/headerSignal.js";

const createRequestHarness = (onEnd) => {
  const handlers = {};

  return {
    on(event, handler) {
      handlers[event] = handler;
      return this;
    },
    end() {
      onEnd?.(handlers);
    },
    destroy(error) {
      handlers.error?.(error);
    }
  };
};

const buildResponse = ({ statusCode, headers = {} }) => ({
  statusCode,
  headers,
  resume: vi.fn(),
  destroy: vi.fn()
});

describe("checkSecurityHeaders", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.validateTarget.mockImplementation((rawUrl) => {
      if (rawUrl.includes("blocked.example")) {
        throw new Error("Target hostname resolves to a non-public address");
      }

      if (rawUrl.includes("/next")) {
        return Promise.resolve({
          url: "https://example.com/next",
          hostname: "example.com",
          protocol: "https:",
          port: 443,
          pathname: "/next",
          search: "",
          addresses: [{ address: "93.184.216.34", family: 4 }]
        });
      }

      return Promise.resolve({
        url: "https://example.com/",
        hostname: "example.com",
        protocol: "https:",
        port: 443,
        pathname: "/",
        search: "",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      });
    });

    mocks.createPinnedLookup.mockReturnValue(vi.fn());

    mocks.httpRequest.mockImplementation(() => {
      throw new Error("http.request should not be called for https targets");
    });
  });

  it("does not wait for target validation after the aggregate scan signal aborts", async () => {
    const controller = new AbortController();

    mocks.validateTarget.mockImplementation(() => new Promise(() => {}));

    const promise = checkSecurityHeaders("https://example.com", controller.signal);
    setTimeout(() => controller.abort(), 10);

    const result = await promise;

    expect(result.reason).toBe("timeout");
    expect(result.error).toBe("TrustScan operation aborted");
    expect(mocks.httpsRequest).not.toHaveBeenCalled();
  });

  it("returns strong result when HEAD provides key headers", async () => {
    mocks.httpsRequest.mockImplementation((options, callback) => createRequestHarness(() => {
      callback(buildResponse({
        statusCode: 200,
        headers: {
          "content-security-policy": "default-src 'self'",
          "strict-transport-security": "max-age=63072000",
          "x-frame-options": "DENY",
          "referrer-policy": "strict-origin-when-cross-origin",
          "x-content-type-options": "nosniff"
        }
      }));
    }));

    const result = await checkSecurityHeaders("example.com");

    expect(result.checkedUrl).toBe("https://example.com/");
    expect(result.statusCode).toBe(200);
    expect(result.grade).toBe("Strong");
    expect(result.present).toEqual(expect.arrayContaining(["CSP", "HSTS", "XFO"]));
    expect(result.scoreDelta).toBeGreaterThan(0);
  });

  it("falls back to GET when HEAD responds with 405", async () => {
    mocks.httpsRequest
      .mockImplementationOnce((options, callback) => createRequestHarness(() => {
        expect(options.method).toBe("HEAD");
        callback(buildResponse({ statusCode: 405, headers: {} }));
      }))
      .mockImplementationOnce((options, callback) => createRequestHarness(() => {
        expect(options.method).toBe("GET");
        callback(buildResponse({
          statusCode: 200,
          headers: {
            "x-content-type-options": "nosniff"
          }
        }));
      }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(result.statusCode).toBe(200);
    expect(result.present).toContain("XCTO");
    expect(mocks.httpsRequest).toHaveBeenCalledTimes(2);
  });

  it("follows redirects and evaluates headers from final target", async () => {
    mocks.httpsRequest
      .mockImplementationOnce((options, callback) => createRequestHarness(() => {
        callback(buildResponse({
          statusCode: 302,
          headers: {
            location: "/next"
          }
        }));
      }))
      .mockImplementationOnce((options, callback) => createRequestHarness(() => {
        callback(buildResponse({
          statusCode: 200,
          headers: {
            "strict-transport-security": "max-age=31536000"
          }
        }));
      }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(mocks.httpsRequest).toHaveBeenCalledTimes(2);
    expect(result.present).toContain("HSTS");
  });

  it("returns negative score when critical headers are missing", async () => {
    mocks.httpsRequest.mockImplementation((options, callback) => createRequestHarness(() => {
      callback(buildResponse({ statusCode: 200, headers: {} }));
    }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(result.grade).toBe("Poor");
    expect(result.scoreDelta).toBeLessThan(0);
    expect(result.missing).toEqual(expect.arrayContaining(["CSP", "HSTS", "XFO"]));
  });

  it("rejects a redirect to a blocked target", async () => {
    mocks.httpsRequest.mockImplementation((options, callback) => createRequestHarness(() => {
      callback(buildResponse({
        statusCode: 302,
        headers: {
          location: "https://blocked.example/"
        }
      }));
    }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(result.reason).toBe("network_error");
    expect(result.error).toBe("Target hostname resolves to a non-public address");
    expect(mocks.httpsRequest).toHaveBeenCalledTimes(1);
    expect(mocks.httpsRequest.mock.calls[0][0].method).toBe("HEAD");
  });

  it("stops redirect chains after the configured limit", async () => {
    mocks.validateTarget.mockImplementation((rawUrl) => Promise.resolve({
      url: rawUrl.includes("/redirect") ? rawUrl : "https://example.com/",
      hostname: "example.com",
      protocol: "https:",
      port: 443,
      pathname: rawUrl.includes("/redirect") ? "/redirect" : "/",
      search: "",
      addresses: [{ address: "93.184.216.34", family: 4 }]
    }));

    mocks.httpsRequest.mockImplementation((options, callback) => createRequestHarness(() => {
      callback(buildResponse({
        statusCode: 302,
        headers: {
          location: "https://example.com/redirect"
        }
      }));
    }));

    const result = await checkSecurityHeaders("https://example.com/redirect");

    expect(result.reason).toBe("network_error");
    expect(result.error).toBe("Too many redirects");
    expect(mocks.httpsRequest).toHaveBeenCalledTimes(6);
  });

  it("destroys a response after headers so a stalled body cannot retain the outbound slot", async () => {
    const response = buildResponse({
      statusCode: 200,
      headers: {
        "content-security-policy": "default-src 'self'"
      }
    });

    mocks.httpsRequest.mockImplementation((options, callback) => createRequestHarness(() => {
      callback(response);
    }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(result.reason).toBe("success");
    expect(result.statusCode).toBe(200);
    expect(response.destroy).toHaveBeenCalledTimes(1);
  });

  it("returns poor result when HEAD and GET both time out", async () => {
    mocks.httpsRequest.mockImplementation(() => createRequestHarness((handlers) => {
      handlers.timeout?.();
    }));

    const result = await checkSecurityHeaders("https://example.com");

    expect(result.grade).toBe("Poor");
    expect(result.scoreDelta).toBe(-25);
    expect(result.error).toBe("Header request timed out");
    expect(mocks.httpsRequest).toHaveBeenCalledTimes(2);
  });
});
