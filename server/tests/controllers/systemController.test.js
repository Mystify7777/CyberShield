import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMock, countDocumentsMock } = vi.hoisted(() => ({
  findMock: vi.fn(),
  countDocumentsMock: vi.fn()
}));

vi.mock("../../src/models/ClientErrorLog.js", () => ({
  default: {
    find: findMock,
    countDocuments: countDocumentsMock,
    create: vi.fn()
  }
}));

vi.mock("../../src/utils/metrics.js", () => ({
  METRIC_KEYS: {
    CLIENT_ERRORS_ACCEPTED: "clientErrorsAccepted",
    CLIENT_ERRORS_RATE_LIMITED: "clientErrorsRateLimited",
    CLIENT_ERRORS_FAILED: "clientErrorsFailed"
  },
  incrementMetric: vi.fn().mockResolvedValue(undefined)
}));

const { exportClientErrorsCsv } = await import("../../src/controllers/systemController.js");

const createResponse = () => {
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  return {
  headers: {},
  body: null,
  done,
  status(code) {
    this.statusCode = code;
    return this;
  },
  setHeader(name, value) {
    this.headers[name] = value;
  },
  send(body) {
    this.body = body;
    resolveDone();
    return this;
  },
  json(body) {
    this.body = body;
    resolveDone();
    return this;
  }
  };
};

describe("system controller diagnostic export", () => {
  beforeEach(() => {
    findMock.mockReset();
    countDocumentsMock.mockReset();
  });

  it("bounds exports at 5000 records and flags truncation", async () => {
    const items = Array.from({ length: 5001 }, (_, index) => ({
      _id: `error_${index}`,
      createdAt: new Date("2026-11-30T00:00:00.000Z"),
      source: "UI",
      message: `error ${index}`
    }));

    const lean = vi.fn().mockResolvedValue(items);
    const limit = vi.fn().mockReturnValue({ lean });
    const sort = vi.fn().mockReturnValue({ limit });
    findMock.mockReturnValue({ sort });

    const req = { query: {} };
    const res = createResponse();

    await exportClientErrorsCsv(req, res, vi.fn());
    await res.done;

    expect(findMock).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledWith(5001);
    expect(res.statusCode).toBe(200);
    expect(res.headers["X-Export-Record-Limit"]).toBe("5000");
    expect(res.headers["X-Export-Truncated"]).toBe("true");

    const lines = res.body.split("\n");
    expect(lines).toHaveLength(5001);
  });

  it("neutralizes spreadsheet formula prefixes during CSV export", async () => {
    const lean = vi.fn().mockResolvedValue([
      {
        createdAt: new Date("2026-11-30T00:00:00.000Z"),
        source: "UI",
        message: "=SUM(A1:A2)"
      }
    ]);
    const limit = vi.fn().mockReturnValue({ lean });
    const sort = vi.fn().mockReturnValue({ limit });
    findMock.mockReturnValue({ sort });

    const req = { query: {} };
    const res = createResponse();

    await exportClientErrorsCsv(req, res, vi.fn());
    await res.done;

    expect(res.body).toContain("'=SUM(A1:A2)");
  });
});
