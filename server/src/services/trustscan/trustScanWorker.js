import TrustScanJob from "../../models/TrustScanJob.js";
import TrustScanReport from "../../models/TrustScanReport.js";
import { MOCK_SCAN_DURATION_MS } from "./constants.js";
import { buildTrustScanReportPayload } from "./reportBuilder.js";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;
const STALE_RUNNING_MS = 2 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const safeErrorMessage = (error) => {
  if (error?.name === "AbortError" || error?.code === "ERR_TRUSTSCAN_ABORTED") {
    return "TrustScan execution timed out";
  }

  return "TrustScan execution failed";
};

const claimTrustScanJob = async (jobId) => {
  const now = new Date();

  return TrustScanJob.findOneAndUpdate(
    {
      _id: jobId,
      $or: [
        { status: "queued" },
        {
          status: "failed",
          nextAttemptAt: { $lte: now },
          attempts: { $lt: MAX_ATTEMPTS }
        },
        {
          status: "running",
          startedAt: { $lte: new Date(Date.now() - STALE_RUNNING_MS) },
          attempts: { $lt: MAX_ATTEMPTS }
        }
      ]
    },
    {
      $set: {
        status: "running",
        startedAt: now,
        error: null
      },
      $inc: { attempts: 1 }
    },
    {
      returnDocument: "after"
    }
  );
};

const persistReportIdempotently = async (payload) => {
  try {
    return await TrustScanReport.findOneAndUpdate(
      { jobId: payload.jobId },
      { $setOnInsert: payload },
      {
        upsert: true,
        returnDocument: "after",
        setDefaultsOnInsert: true
      }
    );
  } catch (error) {
    if (error?.code !== 11000) {
      throw error;
    }

    return TrustScanReport.findOne({ jobId: payload.jobId });
  }
};

const markJobCompleted = async (jobId) => {
  return TrustScanJob.findOneAndUpdate(
    {
      _id: jobId,
      status: "running"
    },
    {
      $set: {
        status: "completed",
        completedAt: new Date(),
        error: null,
        nextAttemptAt: null
      }
    },
    { returnDocument: "after" }
  );
};

const markJobFailed = async (jobId, error) => {
  const current = await TrustScanJob.findById(jobId);
  if (!current || current.status !== "running") {
    return current;
  }

  const attempts = Number(current.attempts || 0);
  const retryable = attempts < MAX_ATTEMPTS;

  return TrustScanJob.findOneAndUpdate(
    {
      _id: jobId,
      status: "running"
    },
    {
      $set: {
        status: "failed",
        completedAt: null,
        error: safeErrorMessage(error),
        nextAttemptAt: retryable
          ? new Date(Date.now() + RETRY_DELAY_MS)
          : null
      }
    },
    { returnDocument: "after" }
  );
};

const scheduleRetry = (jobId) => {
  setTimeout(() => {
    processTrustScanJob(jobId).catch((error) => {
      console.error("TRUSTSCAN RETRY FAILED", error);
    });
  }, RETRY_DELAY_MS);
};

export const processTrustScanJob = async (jobId) => {
  const job = await claimTrustScanJob(jobId);

  if (!job) {
    return null;
  }

  try {
    // Preserve the existing UI ETA while moving execution out of status polling.
    await sleep(MOCK_SCAN_DURATION_MS);

    const payload = await buildTrustScanReportPayload(job);
    const report = await persistReportIdempotently(payload);

    if (!report) {
      throw new Error("TrustScan report persistence failed");
    }

    await markJobCompleted(job._id);
    return report;
  } catch (error) {
    const failedJob = await markJobFailed(job._id, error);
    if (failedJob?.nextAttemptAt) {
      scheduleRetry(job._id);
    }
    throw error;
  }
};

export const enqueueTrustScanJob = (jobId) => {
  setImmediate(() => {
    processTrustScanJob(jobId).catch((error) => {
      console.error("TRUSTSCAN WORKER FAILED", error);
    });
  });
};

export const recoverPendingTrustScanJobs = async () => {
  const pendingJobs = await TrustScanJob.find({
    $or: [
      { status: "queued" },
      {
        status: "failed",
        nextAttemptAt: { $lte: new Date() },
        attempts: { $lt: MAX_ATTEMPTS }
      },
      {
        status: "running",
        startedAt: { $lte: new Date(Date.now() - STALE_RUNNING_MS) },
        attempts: { $lt: MAX_ATTEMPTS }
      }
    ]
  })
    .select("_id")
    .lean();

  pendingJobs.forEach(({ _id }) => enqueueTrustScanJob(_id));
  return pendingJobs.length;
};
