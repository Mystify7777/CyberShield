import { describe, expect, it, vi } from "vitest";
import request from "supertest";

process.env.ENCRYPTION_KEY = "test-encryption-key-for-middleware-tests-32";
process.env.JWT_SECRET ||= "test-jwt-secret-for-middleware-tests";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-for-middleware-tests";

const { xssCalls, sanitizeCalls } = vi.hoisted(() => ({
  xssCalls: [],
  sanitizeCalls: []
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

const { default: app } = await import("../src/app.js");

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
