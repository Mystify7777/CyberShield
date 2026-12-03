import http from "http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  validateTarget: vi.fn(),
  createPinnedLookup: vi.fn()
}));

vi.mock("./urlUtils.js", () => ({
  validateTarget: mocks.validateTarget,
  createPinnedLookup: mocks.createPinnedLookup
}));

import { checkSecurityHeaders } from "./headerSignal.js";

describe("checkSecurityHeaders response lifecycle", () => {
  let server;
  let port;

  beforeEach(async () => {
    mocks.validateTarget.mockResolvedValue({
      url: "http://127.0.0.1/test",
      hostname: "127.0.0.1",
      protocol: "http:",
      pathname: "/test",
      search: "",
      port: 0,
      addresses: [{ address: "127.0.0.1", family: 4 }]
    });

    mocks.createPinnedLookup.mockImplementation((_target) => (
      (_hostname, _options, callback) => callback(null, "127.0.0.1", 4)
    ));

    server = http.createServer((request, response) => {
      response.writeHead(200, {
        "content-security-policy": "default-src 'self'",
        "strict-transport-security": "max-age=31536000",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin"
      });
      response.write("body that is intentionally never completed");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
    mocks.validateTarget.mockResolvedValue({
      url: `http://127.0.0.1:${port}/test`,
      hostname: "127.0.0.1",
      protocol: "http:",
      pathname: "/test",
      search: "",
      port,
      addresses: [{ address: "127.0.0.1", family: 4 }]
    });
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(() => resolve()));
  });

  it("destroys a response after headers so a stalled body cannot retain the outbound slot", async () => {
    const result = await checkSecurityHeaders("http://127.0.0.1/test");

    expect(result.reason).toBe("success");
    expect(result.present).toEqual([
      "CSP",
      "HSTS",
      "XFO",
      "Referrer-Policy",
      "XCTO"
    ]);
    expect(result.statusCode).toBe(200);
  });
});
