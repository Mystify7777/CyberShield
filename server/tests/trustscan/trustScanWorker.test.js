import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  jobFindOneAndUpdate: vi.fn(),
  jobFindById: vi.fn(),
  jobFind: vi.fn(),
  reportFindOneAndUpdate: vi.fn(),
  reportFindOne: vi.fn(),
  buildTrustScanReportPayload: vi.fn()
}));

vi.mock("../../src/models/TrustScanJob.js", () => ({
  default: {
    findOneAndUpdate: mocks.jobFindOneAndUpdate,
    findById: mocks.jobFindById,
    find: mocks.jobFind
  }
}));

vi.mock("../../src/models/TrustScanReport.js", () => ({
  default: {
    findOneAndUpdate: mocks.reportFindOneAndUpdate,
    findOne: mocks.reportFindOne
  }
}));

vi.mock("../../src/services/trustscan/constants.js", () => ({
  MOCK_SCAN_DURATION_MS: 0
}));

vi.mock("../../src/services/trustscan/reportBuilder.js", () => ({
  buildTrustScanReportPayload: mocks.buildTrustScanReportPayload
}));

import {
  processTrustScanJob,
  recoverPendingTrustScanJobs
} from "../../src/services/trustscan/trustScanWorker.js";

describe("TrustScan worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.buildTrustScanReportPayload.mockResolvedValue({
      jobId: "job_1",
      userId: "user_1",
      url: "https://example.com/",
      normalizedDomain: "example.com",
      score: 90,
      verdict: "SAFE",
      confidence: "High",
      factors: [],
      summary: "Safe",
      scanDurationMs: 10,
      scanEvidence: [],
      scanMetadata: {}
    });
  });

  it("atomically claims a queued job before executing it", async () => {
    const job = {
      _id: "job_1",
      status: "running",
      attempts: 1
    };

    mocks.jobFindOneAndUpdate.mockResolvedValue(job);
    mocks.reportFindOneAndUpdate.mockResolvedValue({
      _id: "report_1",
      jobId: "job_1"
    });
    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ _id: "job_1", status: "completed" });

    await processTrustScanJob("job_1");

    expect(mocks.jobFindOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.jobFindOneAndUpdate.mock.calls[0][0]).toEqual({
      _id: "job_1",
      $or: expect.any(Array)
    });
    expect(mocks.buildTrustScanReportPayload).toHaveBeenCalledWith(job);
    expect(mocks.reportFindOneAndUpdate).toHaveBeenCalledWith(
      { jobId: "job_1" },
      { $setOnInsert: expect.objectContaining({ jobId: "job_1" }) },
      expect.objectContaining({
        upsert: true,
        returnDocument: "after"
      })
    );
  });

  it("allows only one concurrent worker to claim a job", async () => {
    const claimedJob = {
      _id: "job_concurrent",
      status: "running",
      attempts: 1
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(claimedJob)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: "job_concurrent", status: "completed" });
    mocks.reportFindOneAndUpdate.mockResolvedValue({
      _id: "report_1",
      jobId: "job_concurrent"
    });

    const results = await Promise.all([
      processTrustScanJob("job_concurrent"),
      processTrustScanJob("job_concurrent")
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(mocks.buildTrustScanReportPayload).toHaveBeenCalledTimes(1);
    expect(mocks.reportFindOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not execute when another worker already owns the job", async () => {
    mocks.jobFindOneAndUpdate.mockResolvedValue(null);

    await expect(processTrustScanJob("job_1")).resolves.toBeNull();

    expect(mocks.buildTrustScanReportPayload).not.toHaveBeenCalled();
    expect(mocks.reportFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it("marks the job failed when report persistence fails", async () => {
    const job = {
      _id: "job_persist_failure",
      status: "running",
      attempts: 1
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({
        _id: "job_persist_failure",
        status: "failed",
        nextAttemptAt: null
      });
    mocks.reportFindOneAndUpdate.mockRejectedValue(
      Object.assign(new Error("duplicate report write"), { code: 11000 })
    );
    mocks.reportFindOne.mockResolvedValue(null);
    mocks.jobFindById.mockResolvedValue(job);

    await expect(processTrustScanJob("job_persist_failure")).rejects.toThrow(
      "TrustScan report persistence failed"
    );

    expect(mocks.jobFindOneAndUpdate.mock.calls[1][1].$set.status).toBe("failed");
  });

  it("marks a failed execution without exposing the internal error", async () => {
    const job = {
      _id: "job_1",
      status: "running",
      attempts: 1
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ _id: "job_1", status: "failed", nextAttemptAt: new Date() });
    mocks.buildTrustScanReportPayload.mockRejectedValue(
      new Error("socket exploded with credentials")
    );
    mocks.jobFindById.mockResolvedValue(job);

    await expect(processTrustScanJob("job_1")).rejects.toThrow(
      "socket exploded with credentials"
    );

    const failureUpdate = mocks.jobFindOneAndUpdate.mock.calls[1];
    expect(failureUpdate[1].$set).toMatchObject({
      status: "failed",
      error: "TrustScan execution failed"
    });
    expect(failureUpdate[1].$set.error).not.toContain("credentials");
  });

  it("recovers queued and retryable jobs on startup", async () => {
    const jobs = [{ _id: "queued_1" }, { _id: "failed_1" }];

    mocks.jobFind.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(jobs)
    });

    const count = await recoverPendingTrustScanJobs();

    expect(count).toBe(2);
    expect(mocks.jobFind).toHaveBeenCalledTimes(1);
  });
});
