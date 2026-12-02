import { describe, expect, it, vi } from "vitest";
import request from "supertest";

process.env.ENCRYPTION_KEY = "test-encryption-key-for-middleware-tests-32";
process.env.JWT_SECRET ||= "test-jwt-secret-for-middleware-tests";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-for-middleware-tests";

const { xssCalls, sanitizeCalls, clientErrorCreate } = vi.hoisted(() => ({
  xssCalls: [],
  sanitizeCalls: [],
  clientErrorCreate: vi.fn()
}));

vi.mock("../src/middlewares/xssMiddleware.js", () => ({
  xssMiddleware: (req, res, next) => {
    xssCalls.push({ ...req.body });
    next();
  }
}));

vi.mock("../src/middlewares/sanitizeMiddleware.js", () => ({
  sanitizeMiddleware: (req, res, next) => {
    sanitizeCalls.push({ ...req.body });
    next();
  }
}));

vi.mock("../src/models/ClientErrorLog.js", () => ({
  default: {
    create: clientErrorCreate,
    find: vi.fn(),
    countDocuments: vi.fn()
  }
}));

vi.mock("../src/utils/metrics.js", () => ({
  METRIC_KEYS: {
    CLIENT_ERRORS_ACCEPTED: "clientErrorsAccepted",
    CLIENT_ERRORS_RATE_LIMITED: "clientErrorsRateLimited",
    CLIENT_ERRORS_FAILED: "clientErrorsFailed"
  },
  incrementMetric: vi.fn().mockResolvedValue(undefined)
}));

const { default: app } = await import("../src/app.js");
clientErrorCreate.mockResolvedValue({ _id: "error_1" });

const {
  buildClientErrorQuery,
  logClientError
} = await import("../src/controllers/systemController.js");

const { redactDiagnosticText } = await import(
  "../src/utils/diagnosticRedaction.js"
);

describe("application middleware order", () => {
  it("parses JSON before XSS and Mongo-key sanitization", async () => {
    xssCalls.length = 0;
    sanitizeCalls.length = 0;

    const response = await request(app)
      .post("/api/unknown")
      .send({
        message: "<script>alert(1)</script>",
        $where: "malicious"
      });

    expect(response.status).toBe(404);
    expect(xssCalls).toHaveLength(1);
    expect(sanitizeCalls).toHaveLength(1);
    expect(xssCalls[0]).toEqual({
      message: "<script>alert(1)</script>",
      $where: "malicious"
    });
    expect(sanitizeCalls[0]).toEqual({
      message: "<script>alert(1)</script>",
      $where: "malicious"
    });
  });

  it("returns a safe 400 for malformed JSON before sanitizers run", async () => {
    xssCalls.length = 0;
    sanitizeCalls.length = 0;

    const response = await request(app)
      .post("/api/unknown")
      .set("Content-Type", "application/json")
      .send('{"message":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      message: "Invalid JSON payload",
      code: "INVALID_JSON"
    });
    expect(xssCalls).toHaveLength(0);
    expect(sanitizeCalls).toHaveLength(0);
  });

  it("rejects diagnostic payloads above 32 KB before the global JSON parser", async () => {
    const response = await request(app)
      .post("/api/system/client-errors")
      .send({ message: "x".repeat(33 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      success: false,
      message: "Request body too large",
      code: "PAYLOAD_TOO_LARGE"
    });
  });

  it("rejects caller-supplied identity fields", async () => {
    const response = await request(app)
      .post("/api/system/client-errors")
      .send({
        message: "anonymous diagnostic",
        userId: "507f1f77bcf86cd799439011"
      });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("DIAGNOSTIC_UNKNOWN_FIELD");
    expect(clientErrorCreate).not.toHaveBeenCalled();
  });

  it("rate limits diagnostic ingestion at 20 requests per IP", async () => {
    const testIp = "198.51.100.77";
    const responses = [];

    for (let index = 0; index < 21; index += 1) {
      responses.push(
        await request(app)
          .post("/api/system/client-errors")
          .set("X-Forwarded-For", testIp)
          .send({ message: "rate-limit-test" })
      );
    }

    expect(responses.slice(0, 20).every(
      (response) => response.status === 201
    )).toBe(true);
    expect(responses[20].status).toBe(429);
    expect(responses[20].body.code).toBe("CLIENT_ERROR_RATE_LIMITED");
  });

  it("derives authenticated identity from req.user instead of the body", async () => {
    clientErrorCreate.mockResolvedValueOnce({ _id: "error_1" });

    const req = {
      body: {
        message: "authenticated diagnostic",
        userId: "forged-user-id"
      },
      user: { _id: "verified-user-id" }
    };

    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn()
    };
    const next = vi.fn();

    // This direct controller test bypasses the route's unknown-field guard so
    // the controller itself proves that body.userId is never persisted.
    await logClientError(req, res, next);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clientErrorCreate).toHaveBeenCalledWith(expect.objectContaining({
      userId: "verified-user-id",
      identityType: "authenticated"
    }));
    expect(clientErrorCreate.mock.calls.at(-1)[0].userId).not.toBe("forged-user-id");
  });

  it("treats admin search input as literal text instead of executable regex", () => {
    const query = buildClientErrorQuery({ q: ".*" });
    expect(query.$or[0].message.$regex).toBe("\\." + "\\*");
  });

  it("redacts secrets and PII from diagnostic text", () => {
    const input = [
      "Authorization: Bearer abc.def.ghi",
      "cookie: session=secret-cookie",
      "email user@example.com",
      "password=hunter2",
      "https://example.test/reset?token=secret-query-token"
    ].join("\n");

    const redacted = redactDiagnosticText(input);

    expect(redacted).not.toContain("abc.def.ghi");
    expect(redacted).not.toContain("secret-cookie");
    expect(redacted).not.toContain("user@example.com");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("secret-query-token");
    expect(redacted.match(/\[REDACTED\]/g)).toHaveLength(5);
  });

  it("returns a stable JSON 404 for unknown API routes", async () => {
    const response = await request(app).get("/api/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      message: "Route not found",
      code: "ROUTE_NOT_FOUND"
    });
  });
});
