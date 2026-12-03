import { sendError, sendSuccess } from "../utils/response.js";
import { validationResult } from "express-validator";
import TrustScanJob from "../models/TrustScanJob.js";
import TrustScanReport from "../models/TrustScanReport.js";
import { MOCK_SCAN_DURATION_MS } from "../services/trustscan/constants.js";
import { enqueueTrustScanJob } from "../services/trustscan/trustScanWorker.js";
import asyncHandler from "../utils/asyncHandler.js";
import { normalizeTarget, validateTarget } from "../services/trustscan/urlUtils.js";

const countRecentTrustScans = async (userId, sinceDate) => {
  if (typeof TrustScanJob.countDocuments === "function") {
    return TrustScanJob.countDocuments({
      userId,
      createdAt: { $gte: sinceDate }
    });
  }

  return 0;
};

const PUBLIC_TRUSTSCAN_FACTOR_FIELDS = [
  "key",
  "label",
  "impact",
  "status",
  "reason",
  "detail"
];

const toPublicTrustScanFactor = (factor) =>
  Object.fromEntries(
    PUBLIC_TRUSTSCAN_FACTOR_FIELDS
      .filter((field) => factor?.[field] !== undefined)
      .map((field) => [field, factor[field]])
  );

const toPublicTrustScanReport = (report) => ({
  url: report.url,
  normalizedDomain: report.normalizedDomain,
  score: report.score,
  verdict: report.verdict,
  confidence: report.confidence,
  factors: Array.isArray(report.factors)
    ? report.factors.map(toPublicTrustScanFactor)
    : [],
  summary: report.summary,
  scanDurationMs: report.scanDurationMs,
  scanEvidence: Array.isArray(report.scanEvidence)
    ? report.scanEvidence.map((event) => ({
        key: event.key,
        label: event.label,
        message: event.message,
        reason: event.reason,
        status: event.status,
        durationMs: event.durationMs,
        occurredAt: event.occurredAt
      }))
    : [],
  createdAt: report.createdAt
});

const getTrustScanValidationMessage = (errors) => {
  const messages = errors.map((error) => error.msg);

  if (messages.includes("Invalid URL format") && !messages.includes("URL is required")) {
    return "Invalid URL format";
  }

  return "Validation failed";
};

export const createTrustScan = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const validationErrors = errors.array();
    return sendError(
      res,
      400,
      getTrustScanValidationMessage(validationErrors),
      validationErrors
    );
  }

  const { url } = req.body;

  if (!url || typeof url !== "string" || !url.trim()) {
    return sendError(res, 400, "Valid URL is required");
  }

  let parsedTarget;

  try {
    parsedTarget = normalizeTarget(url.trim());
  } catch {
    return sendError(res, 400, "Invalid URL format");
  }

  let normalizedTarget;

  try {
    normalizedTarget = await validateTarget(parsedTarget.url);
  } catch {
    return sendError(res, 400, "Target is not allowed");
  }

  const normalized = {
    url: normalizedTarget.url,
    normalizedDomain: normalizedTarget.hostname.toLowerCase()
  };

  // Per-user rate limit: max 5 scans per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recentScans = await countRecentTrustScans(req.user._id, oneHourAgo);

  if (recentScans >= 5) {
    return sendError(res, 429, "Rate limit exceeded: maximum 5 scans per hour");
  }

  // Check for duplicate scan (prevent duplicate processing)
  const existingJob = await TrustScanJob.findOne({
    userId: req.user._id,
    normalizedDomain: normalized.normalizedDomain,
    status: { $in: ["queued", "running"] },
    createdAt: { $gte: new Date(Date.now() - 30 * 1000) } // within last 30 seconds
  });

  if (existingJob) {
    return sendError(res, 409, "A scan for this URL is already in progress");
  }

  let job;

  try {
    job = await TrustScanJob.create({
      userId: req.user._id,
      url: normalized.url,
      normalizedDomain: normalized.normalizedDomain,
      status: "queued"
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "A scan for this URL is already in progress");
    }

    throw error;
  }

  enqueueTrustScanJob(job._id);

  return sendSuccess(res, {
    jobId: job._id,
    status: job.status,
    url: job.url,
    normalizedDomain: job.normalizedDomain,
    etaSeconds: Math.ceil(MOCK_SCAN_DURATION_MS / 1000)
  }, 201, "TrustScan job created");
});

export const getTrustScanById = asyncHandler(async (req, res) => {
  try {
    const job = await TrustScanJob.findOne({
      _id: req.params.id,
      userId: req.user._id
    })
      .select("-leaseToken")
      .lean();

    if (!job) {
      return sendError(res, 404, "TrustScan job not found");
    }

    const report = await TrustScanReport.findOne({
      jobId: job._id,
      userId: req.user._id
    }).lean();

    return sendSuccess(res, {
      job,
      report
    });
  } catch (error) {
    console.error("TRUSTSCAN STATUS READ FAILED", error);
    return sendError(res, 500, "Unable to retrieve TrustScan status");
  }
});

export const getTrustScanHistory = asyncHandler(async (req, res) => {
  const rawPage = Number.parseInt(req.query.page, 10);
  const rawLimit = Number.parseInt(req.query.limit, 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 20) : 10;
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    TrustScanReport.find({ userId: req.user._id })
      .select("jobId url normalizedDomain score verdict summary createdAt")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    TrustScanReport.countDocuments({ userId: req.user._id })
  ]);

  const totalPages = total > 0 ? Math.ceil(total / limit) : 0;

  return sendSuccess(res, {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page * limit < total
    }
  });
});

export const setTrustScanReportPublic = asyncHandler(async (req, res) => {
  if (typeof req.body?.isPublic !== "boolean") {
    return sendError(res, 400, "isPublic must be a boolean");
  }

  const report = await TrustScanReport.findOne({
    _id: req.params.id,
    userId: req.user._id
  });

  if (!report) {
    return sendError(res, 404, "Report not found");
  }

  report.isPublic = req.body.isPublic;
  await report.save();

  return sendSuccess(res, {
    isPublic: report.isPublic
  });
});

export const getPublicTrustScanReport = asyncHandler(async (req, res) => {
  const report = await TrustScanReport.findOne({
    _id: req.params.id,
    isPublic: true
  }).lean();

  if (!report) {
    return sendError(res, 404, "Report not found");
  }

  return sendSuccess(res, {
    report: toPublicTrustScanReport(report)
  });
});
