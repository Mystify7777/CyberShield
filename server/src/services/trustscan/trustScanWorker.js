import { randomUUID } from "node:crypto";
import TrustScanJob from "../../models/TrustScanJob.js";
import TrustScanReport from "../../models/TrustScanReport.js";
import { MOCK_SCAN_DURATION_MS } from "./constants.js";
import { buildTrustScanReportPayload } from "./reportBuilder.js";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;
const STALE_RUNNING_MS = 2 * 60 * 1000;
const LEASE_HEARTBEAT_MS = 30 * 1000;
const RECOVERY_INTERVAL_MS = 5 * 1000;
const RECOVERY_BATCH_SIZE = 25;
const DISPATCH_CONCURRENCY = 2;
const MAX_PENDING_DISPATCHES = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const safeErrorMessage = (error) => {
  if (error?.name === "AbortError" || error?.code === "ERR_TRUSTSCAN_ABORTED") {
    return "TrustScan execution timed out";
  }

  return "TrustScan execution failed";
};

const pendingDispatches = [];
const pendingDispatchIds = new Set();
let activeDispatches = 0;
let recoveryInterval = null;
let retryWakeTimer = null;
let recoveryRunning = false;

const unrefTimer = (timer) => {
  timer?.unref?.();
  return timer;
};

const drainDispatchQueue = () => {
  while (
    activeDispatches < DISPATCH_CONCURRENCY &&
    pendingDispatches.length > 0
  ) {
    const jobId = pendingDispatches.shift();
    pendingDispatchIds.delete(String(jobId));
    activeDispatches += 1;

    processTrustScanJob(jobId)
      .catch((error) => {
        console.error("TRUSTSCAN WORKER FAILED", error);
      })
      .finally(() => {
        activeDispatches -= 1;
        drainDispatchQueue();
      });
  }
};

const queueDispatch = (jobId) => {
  const key = String(jobId);

  if (pendingDispatchIds.has(key)) {
    return;
  }

  if (pendingDispatches.length >= MAX_PENDING_DISPATCHES) {
    return;
  }

  pendingDispatchIds.add(key);
  pendingDispatches.push(jobId);
  setImmediate(drainDispatchQueue);
};

const claimTrustScanJob = async (jobId) => {
  const now = new Date();
  const leaseToken = randomUUID();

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
        leaseToken,
        error: null,
        nextAttemptAt: null
      },
      $inc: { attempts: 1 }
    },
    {
      returnDocument: "after"
    }
  );
};

const hasPersistedReport = async (jobId) =>
  TrustScanReport.findOne({ jobId }).lean();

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

const markJobCompleted = async (jobId, leaseToken) => {
  return TrustScanJob.findOneAndUpdate(
    {
      _id: jobId,
      status: "running",
      leaseToken
    },
    {
      $set: {
        status: "completed",
        completedAt: new Date(),
        error: null,
        nextAttemptAt: null
      },
      $unset: {
        leaseToken: 1
      }
    },
    { returnDocument: "after" }
  );
};

const markJobFailed = async (jobId, leaseToken, error) => {
  const current = await TrustScanJob.findOne({
    _id: jobId,
    status: "running",
    leaseToken
  }).lean();

  if (!current) {
    return null;
  }

  const attempts = Number(current.attempts || 0);
  const retryable = attempts < MAX_ATTEMPTS;

  return TrustScanJob.findOneAndUpdate(
    {
      _id: jobId,
      status: "running",
      leaseToken
    },
    {
      $set: {
        status: "failed",
        completedAt: null,
        error: safeErrorMessage(error),
        nextAttemptAt: retryable
          ? new Date(Date.now() + RETRY_DELAY_MS)
          : null
      },
      $unset: {
        leaseToken: 1
      }
    },
    { returnDocument: "after" }
  );
};

const renewLease = (jobId, leaseToken) =>
  TrustScanJob.updateOne(
    {
      _id: jobId,
      status: "running",
      leaseToken
    },
    {
      $set: {
        startedAt: new Date()
      }
    }
  );

const startLeaseHeartbeat = (jobId, leaseToken) => {
  const timer = setInterval(() => {
    renewLease(jobId, leaseToken).catch((error) => {
      console.error("TRUSTSCAN LEASE RENEWAL FAILED", error);
    });
  }, LEASE_HEARTBEAT_MS);

  return unrefTimer(timer);
};

const scheduleRecoveryWake = (delayMs) => {
  if (retryWakeTimer) {
    clearTimeout(retryWakeTimer);
  }

  retryWakeTimer = unrefTimer(
    setTimeout(() => {
      retryWakeTimer = null;
      recoverPendingTrustScanJobs().catch((error) => {
        console.error("TRUSTSCAN RECOVERY FAILED", error);
      });
    }, Math.max(0, delayMs))
  );
};

const scheduleNextRetryWake = async () => {
  const nextRetry = await TrustScanJob.findOne({
    status: "failed",
    attempts: { $lt: MAX_ATTEMPTS },
    nextAttemptAt: { $ne: null }
  })
    .sort({ nextAttemptAt: 1 })
    .select("_id nextAttemptAt")
    .lean();

  if (!nextRetry?.nextAttemptAt) {
    return;
  }

  scheduleRecoveryWake(
    Math.max(0, new Date(nextRetry.nextAttemptAt).getTime() - Date.now())
  );
};

const startRecoveryScheduler = () => {
  if (recoveryInterval) {
    return;
  }

  recoveryInterval = unrefTimer(
    setInterval(() => {
      recoverPendingTrustScanJobs().catch((error) => {
        console.error("TRUSTSCAN RECOVERY FAILED", error);
      });
    }, RECOVERY_INTERVAL_MS)
  );
};

export const processTrustScanJob = async (jobId) => {
  const job = await claimTrustScanJob(jobId);

  if (!job) {
    return null;
  }

  const leaseToken = job.leaseToken;
  const heartbeat = startLeaseHeartbeat(job._id, leaseToken);

  try {
    // A report already persisted is authoritative. Recover lifecycle state without rerunning scanners.
    const existingReport = await hasPersistedReport(job._id);
    if (existingReport) {
      const completedJob = await markJobCompleted(job._id, leaseToken);

      if (!completedJob) {
        throw new Error("TrustScan job ownership lost before completion");
      }

      return existingReport;
    }

    // Preserve the existing UI ETA while moving execution out of status polling.
    await sleep(MOCK_SCAN_DURATION_MS);

    const payload = await buildTrustScanReportPayload(job);

    const ownerBeforePersist = await TrustScanJob.findOne({
      _id: job._id,
      status: "running",
      leaseToken
    })
      .select("_id")
      .lean();

    if (!ownerBeforePersist) {
      throw new Error("TrustScan job ownership lost before report persistence");
    }

    let report;

    try {
      report = await persistReportIdempotently(payload);
    } catch (error) {
      throw new Error("TrustScan report persistence failed", { cause: error });
    }

    if (!report) {
      throw new Error("TrustScan report persistence failed");
    }

    const completedJob = await markJobCompleted(job._id, leaseToken);

    if (!completedJob) {
      // The report is durable. A later recovery pass will reconcile the job without rerunning execution.
      throw new Error("TrustScan job completion transition failed");
    }

    return report;
  } catch (error) {
    try {
      const failedJob = await markJobFailed(job._id, leaseToken, error);

      if (failedJob?.nextAttemptAt) {
        scheduleRecoveryWake(
          Math.max(
            0,
            new Date(failedJob.nextAttemptAt).getTime() - Date.now()
          )
        );
      }
    } catch (failureStateError) {
      console.error("TRUSTSCAN FAILURE STATE UPDATE FAILED", failureStateError);
      console.error("TRUSTSCAN ORIGINAL ERROR", error);
    }

    throw error;
  } finally {
    clearInterval(heartbeat);
  }
};

export const enqueueTrustScanJob = (jobId) => {
  queueDispatch(jobId);
};

export const startTrustScanRecoveryScheduler = () => {
  startRecoveryScheduler();
};

export const recoverPendingTrustScanJobs = async () => {
  if (recoveryRunning) {
    return 0;
  }

  recoveryRunning = true;

  try {
    const now = new Date();
    const pendingJobs = await TrustScanJob.find({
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
    })
      .sort({ createdAt: 1 })
      .limit(RECOVERY_BATCH_SIZE)
      .select("_id")
      .lean();

    pendingJobs.forEach(({ _id }) => queueDispatch(_id));

    await scheduleNextRetryWake();

    return pendingJobs.length;
  } finally {
    recoveryRunning = false;
  }
};
