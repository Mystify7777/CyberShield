import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  jobFindOneAndUpdate: vi.fn(),
  jobFindById: vi.fn(),
  jobFindOne: vi.fn(),
  jobFind: vi.fn(),
  jobUpdateOne: vi.fn(),
  reportFindOneAndUpdate: vi.fn(),
  reportFindOne: vi.fn(),
  buildTrustScanReportPayload: vi.fn()
}));

vi.mock("../../src/models/TrustScanJob.js", () => ({
  default: {
    findOneAndUpdate: mocks.jobFindOneAndUpdate,
    findById: mocks.jobFindById,
    findOne: mocks.jobFindOne,
    find: mocks.jobFind,
    updateOne: mocks.jobUpdateOne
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

const queryResult = (value) => ({
  select: vi.fn().mockReturnThis(),
  sort: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  lean: vi.fn().mockResolvedValue(value)
});

describe("TrustScan worker", () => {
  beforeEach(() => {
    vi.resetAllMocks();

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

    mocks.reportFindOne.mockReturnValue(queryResult(null));
    mocks.jobFindOne.mockReturnValue(queryResult({ _id: "job_1", status: "running" }));
  });

  it("atomically claims a queued job before executing it", async () => {
    const job = {
      _id: "job_1",
      status: "running",
      attempts: 1,
      leaseToken: "lease-1"
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ _id: "job_1", status: "completed" });
    mocks.reportFindOneAndUpdate.mockResolvedValue({
      _id: "report_1",
      jobId: "job_1"
    });

    await processTrustScanJob("job_1");

    expect(mocks.jobFindOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.jobFindOneAndUpdate.mock.calls[0][0]).toEqual({
      _id: "job_1",
      $or: expect.any(Array)
    });
    expect(mocks.jobFindOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      status: "running",
      leaseToken: expect.any(String)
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

    expect(mocks.jobFindOneAndUpdate.mock.calls[1][0]).toEqual({
      _id: "job_1",
      status: "running",
      leaseToken: "lease-1"
    });
  });

  it("allows only one concurrent worker to claim a job", async () => {
    const claimedJob = {
      _id: "job_concurrent",
      status: "running",
      attempts: 1,
      leaseToken: "lease-1"
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(claimedJob)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: "job_concurrent", status: "completed" });
    mocks.reportFindOne.mockReturnValue(queryResult(null));
    mocks.jobFindOne.mockReturnValue(
      queryResult({ _id: "job_concurrent", status: "running" })
    );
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

  it("completes a claimed job from an existing report without rerunning scanners", async () => {
    const job = {
      _id: "job_recovered",
      status: "running",
      attempts: 2,
      leaseToken: "lease-recovery"
    };

    mocks.jobFindOneAndUpdate.mockResolvedValueOnce(job).mockResolvedValueOnce({
      _id: "job_recovered",
      status: "completed"
    });
    mocks.reportFindOne.mockReturnValue(
      queryResult({ _id: "report_1", jobId: "job_recovered" })
    );

    const result = await processTrustScanJob("job_recovered");

    expect(result).toMatchObject({ jobId: "job_recovered" });
    expect(mocks.buildTrustScanReportPayload).not.toHaveBeenCalled();
    expect(mocks.reportFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.jobFindOneAndUpdate.mock.calls[1][0]).toEqual({
      _id: "job_recovered",
      status: "running",
      leaseToken: "lease-recovery"
    });
  });

  it("rejects completion when the worker no longer owns the lease", async () => {
    const job = {
      _id: "job_lost_lease",
      status: "running",
      attempts: 1,
      leaseToken: "lease-old"
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    mocks.reportFindOne.mockReturnValue(queryResult(null));
    mocks.reportFindOneAndUpdate.mockResolvedValue({
      _id: "report_1",
      jobId: "job_lost_lease"
    });
    mocks.jobFindOne
      .mockReturnValueOnce(queryResult({ _id: "job_lost_lease", status: "running" }))
      .mockReturnValueOnce(queryResult(null));
    mocks.buildTrustScanReportPayload.mockResolvedValue({
      jobId: "job_lost_lease",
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

    await expect(processTrustScanJob("job_lost_lease")).rejects.toThrow(
      "TrustScan job ownership lost before completion"
    );

    expect(mocks.jobFindOneAndUpdate.mock.calls[1][0]).toEqual({
      _id: "job_lost_lease",
      status: "running",
      leaseToken: "lease-old"
    });
  });

  it("marks the job failed when report persistence fails", async () => {
    const job = {
      _id: "job_persist_failure",
      status: "running",
      attempts: 1,
      leaseToken: "lease-persist"
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({
        _id: "job_persist_failure",
        status: "failed",
        nextAttemptAt: null
      });
    mocks.reportFindOneAndUpdate.mockRejectedValue(new Error("database unavailable"));
    mocks.jobFindOne.mockReturnValue(queryResult(job));

    await expect(processTrustScanJob("job_persist_failure")).rejects.toThrow(
      "TrustScan report persistence failed"
    );

    expect(mocks.jobFindOneAndUpdate.mock.calls[1][0]).toEqual({
      _id: "job_persist_failure",
      status: "running",
      leaseToken: "lease-persist"
    });
    expect(mocks.jobFindOneAndUpdate.mock.calls[1][1].$set).toMatchObject({
      status: "failed",
      error: "TrustScan execution failed"
    });
  });

  it("reconciles a persisted report after completion transition failure", async () => {
    vi.useFakeTimers();

    const firstJob = {
      _id: "job_reconcile",
      status: "running",
      attempts: 1,
      leaseToken: "lease-first"
    };
    const retryJob = {
      _id: "job_reconcile",
      status: "running",
      attempts: 2,
      leaseToken: "lease-second"
    };
    const report = {
      _id: "report_reconcile",
      jobId: "job_reconcile"
    };

    mocks.jobFindOneAndUpdate
      .mockResolvedValueOnce(firstJob)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        _id: "job_reconcile",
        status: "failed",
        nextAttemptAt: new Date(Date.now() + 5_000)
      })
      .mockResolvedValueOnce(retryJob)
      .mockResolvedValueOnce({
        _id: "job_reconcile",
        status: "completed"
      });

    mocks.reportFindOne
      .mockReturnValueOnce(queryResult(null))
      .mockReturnValueOnce(queryResult(report));
    mocks.jobFindOne
      .mockReturnValueOnce(queryResult(firstJob))
      .mockReturnValueOnce(queryResult(firstJob));
    mocks.reportFindOneAndUpdate.mockResolvedValue(report);

    await expect(processTrustScanJob("job_reconcile")).rejects.toThrow(
      "TrustScan job completion transition failed"
    );

    const recovered = await processTrustScanJob("job_reconcile");

    expect(recovered).toEqual(report);
    expect(mocks.buildTrustScanReportPayload).toHaveBeenCalledTimes(1);
    expect(mocks.reportFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.jobFindOneAndUpdate).toHaveBeenCalledTimes(5);

    vi.useRealTimers();
  });

  it("preserves the original execution error when failure-state persistence fails", async () => {
    const job = {
      _id: "job_failure_state",
      status: "running",
      attempts: 1,
      leaseToken: "lease-failure"
    };

    mocks.jobFindOneAndUpdate.mockResolvedValueOnce(job);
    mocks.jobFindOne.mockReturnValue(queryResult(job));
    mocks.jobFindOneAndUpdate.mockRejectedValueOnce(new Error("failure state database unavailable"));
    mocks.buildTrustScanReportPayload.mockRejectedValue(
      new Error("socket exploded with credentials")
    );

    await expect(processTrustScanJob("job_failure_state")).rejects.toThrow(
      "socket exploded with credentials"
    );
  });

  it("recovers queued and future retryable jobs in bounded batches", async () => {
    const jobs = [{ _id: "queued_1" }, { _id: "failed_1" }];

    const findChain = {
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(jobs)
    };

    mocks.jobFind.mockReturnValue(findChain);
    mocks.jobFindOne.mockReturnValue(
      queryResult({
        _id: "future_retry",
        nextAttemptAt: new Date(Date.now() + 60_000)
      })
    );

    const count = await recoverPendingTrustScanJobs();

    expect(count).toBe(2);
    expect(mocks.jobFind).toHaveBeenCalledTimes(1);
    expect(findChain.limit).toHaveBeenCalledWith(25);
    expect(mocks.jobFindOne).toHaveBeenCalledWith({
      status: "failed",
      attempts: { $lt: 3 },
      nextAttemptAt: { $ne: null }
    });
  });
});
