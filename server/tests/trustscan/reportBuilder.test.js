import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkDomainSignals: vi.fn(),
  checkReputationSignals: vi.fn(),
  checkSecurityHeaders: vi.fn(),
  runSslTlsCheck: vi.fn()
}));

vi.mock("../../src/services/trustScanSignals.js", () => ({
  checkDomainSignals: mocks.checkDomainSignals,
  checkReputationSignals: mocks.checkReputationSignals,
  checkSecurityHeaders: mocks.checkSecurityHeaders,
  runSslTlsCheck: mocks.runSslTlsCheck
}));

vi.mock("../../src/services/trustscan/networkUtils.js", async () => {
  const actual = await vi.importActual("../../src/services/trustscan/networkUtils.js");
  return {
    ...actual,
    TRUSTSCAN_MAX_CONCURRENT_SCANS: 2,
    TRUSTSCAN_SCAN_TIMEOUT_MS: 12000
  };
});

import {
  buildTrustScanReportPayload,
  clearTrustScanSignalCache
} from "../../src/services/trustscan/reportBuilder.js";

describe("TrustScan report builder cache", () => {
  beforeEach(() => {
    clearTrustScanSignalCache();
    vi.clearAllMocks();

    mocks.runSslTlsCheck.mockResolvedValue({
      valid: true,
      issuer: "Test Issuer",
      reason: "success",
      expiresAt: "2030-01-01T00:00:00.000Z",
      daysRemaining: 365
    });
    mocks.checkSecurityHeaders.mockResolvedValue({
      present: ["CSP"],
      missing: [],
      scoreDelta: 0,
      grade: "Good",
      reason: "success"
    });
    mocks.checkDomainSignals.mockResolvedValue({
      resolves: true,
      mx: true,
      ageDays: 1000,
      nameservers: 2,
      scoreDelta: 0,
      grade: "Healthy",
      reason: "success",
      checkedDomain: "example.com"
    });
    mocks.checkReputationSignals.mockResolvedValue({
      listed: false,
      scoreDelta: 0,
      grade: "Clean",
      reason: "success",
      source: "Test",
      checkedUrl: "https://example.com/"
    });
  });

  it("reuses signal cache but creates distinct job payloads", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T10:00:00.000Z"));

    const first = await buildTrustScanReportPayload({
      _id: "job_1",
      userId: "user_1",
      url: "https://example.com/",
      normalizedDomain: "example.com"
    });

    vi.advanceTimersByTime(1000);

    const second = await buildTrustScanReportPayload({
      _id: "job_2",
      userId: "user_2",
      url: "https://example.com/",
      normalizedDomain: "example.com"
    });

    expect(mocks.runSslTlsCheck).toHaveBeenCalledTimes(1);
    expect(mocks.checkSecurityHeaders).toHaveBeenCalledTimes(1);
    expect(mocks.checkDomainSignals).toHaveBeenCalledTimes(1);
    expect(mocks.checkReputationSignals).toHaveBeenCalledTimes(1);
    expect(first.jobId).toBe("job_1");
    expect(second.jobId).toBe("job_2");
    expect(first.userId).toBe("user_1");
    expect(second.userId).toBe("user_2");
    expect(first.scanEvidence).not.toBe(second.scanEvidence);
    expect(first.scanEvidence[0].occurredAt).not.toBe(second.scanEvidence[0].occurredAt);
    expect(first.factors).not.toBe(second.factors);

    first.scanEvidence[0].message = "mutated";
    first.factors[0].detail = "mutated";

    expect(second.scanEvidence[0].message).not.toBe("mutated");
    expect(second.factors[0].detail).not.toBe("mutated");

    vi.useRealTimers();
  });

  it("does not collapse case-sensitive URL paths into the same cache entry", async () => {
    await buildTrustScanReportPayload({
      _id: "job_path_1",
      userId: "user_1",
      url: "https://example.com/Path",
      normalizedDomain: "example.com"
    });

    await buildTrustScanReportPayload({
      _id: "job_path_2",
      userId: "user_2",
      url: "https://example.com/path",
      normalizedDomain: "example.com"
    });

    expect(mocks.runSslTlsCheck).toHaveBeenCalledTimes(2);
    expect(mocks.checkSecurityHeaders).toHaveBeenCalledTimes(2);
    expect(mocks.checkDomainSignals).toHaveBeenCalledTimes(2);
    expect(mocks.checkReputationSignals).toHaveBeenCalledTimes(2);
  });

  it("reuses the cache for URL fragments but keeps per-job URL metadata", async () => {
    const first = await buildTrustScanReportPayload({
      _id: "job_fragment_1",
      userId: "user_1",
      url: "https://example.com/#first",
      normalizedDomain: "example.com"
    });

    const second = await buildTrustScanReportPayload({
      _id: "job_fragment_2",
      userId: "user_2",
      url: "https://example.com/#second",
      normalizedDomain: "example.com"
    });

    expect(mocks.runSslTlsCheck).toHaveBeenCalledTimes(1);
    expect(mocks.checkReputationSignals).toHaveBeenCalledTimes(1);
    expect(first.factors).not.toBe(second.factors);
    expect(second.scanEvidence).toHaveLength(4);
  });
});
