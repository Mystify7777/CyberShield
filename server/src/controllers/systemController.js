import ClientErrorLog from "../models/ClientErrorLog.js";
import { validationResult } from "express-validator";
import { sendError, sendSuccess } from "../utils/response.js";
import asyncHandler from "../utils/asyncHandler.js";
import { incrementMetric, METRIC_KEYS } from "../utils/metrics.js";

const MAX_EXPORT_RECORDS = 5000;

const SECRET_PATTERNS = [
  /\b(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer\s+)?[^\s,;]+/gi,
  /\b(?:cookie|set-cookie)\s*[:=]\s*[^\n]+/gi,
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token)\s*[:=]\s*[^\s,;&]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
];
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;

export const redactDiagnosticText = (value) => {
  if (value === undefined || value === null) return value;
  let redacted = String(value);
  for (const pattern of SECRET_PATTERNS) redacted = redacted.replace(pattern, "[REDACTED]");
  return redacted.replace(EMAIL_PATTERN, "[REDACTED]");
};

const normalizeDiagnosticText = (value, maxLength) => {
  if (value === undefined || value === null) return undefined;
  const normalized = redactDiagnosticText(value).trim();
  return normalized ? normalized.slice(0, maxLength) : undefined;
};

const escapeRegex = (value) => String(value).split("").map((char) =>
  ".+*?^$()[]{}|\\".includes(char) ? `\\${char}` : char
).join("");

export const buildClientErrorQuery = ({ source, statusCode, q, fromDate, toDate, range, type }) => {
  const query = {};
  if (source !== undefined) query.source = source;
  if (statusCode !== undefined) query.statusCode = Number(statusCode);
  else if (type === "5xx") query.statusCode = { $gte: 500, $lte: 599 };
  if (q) {
    const escapedQuery = escapeRegex(q);
    query.$or = [
      { message: { $regex: escapedQuery, $options: "i" } },
      { path: { $regex: escapedQuery, $options: "i" } },
      { method: { $regex: escapedQuery, $options: "i" } }
    ];
  }
  if (fromDate || toDate) {
    query.createdAt = {};
    if (fromDate) query.createdAt.$gte = new Date(fromDate + "T00:00:00.000Z");
    if (toDate) query.createdAt.$lte = new Date(toDate + "T23:59:59.999Z");
  } else if (range === "24h" || range === "7d") {
    const durationMs = range === "24h" ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
    query.createdAt = { $gte: new Date(Date.now() - durationMs) };
  }
  return query;
};

const validateQuery = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    sendError(res, 400, "Validation failed", errors.array(), "DIAGNOSTIC_QUERY_INVALID");
    return false;
  }
  return true;
};

const csvEscape = (value) => {
  if (value === undefined || value === null) return "";
  let text = redactDiagnosticText(value).replace(/\r?\n|\r/g, " ");
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return "\"" + text.replace(/"/g, '""') + "\"";
};

export const logClientError = asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return sendError(res, 400, "Validation failed", errors.array());

  const { message, stack, componentStack, source, path, method, statusCode, userAgent } = req.body;
  if (!message || !String(message).trim()) return sendError(res, 400, "Message is required");

  const authenticatedUserId = req.user?._id;
  let created;

  try {
    created = await ClientErrorLog.create({
      message: normalizeDiagnosticText(message, 2000),
      stack: normalizeDiagnosticText(stack, 10000),
      componentStack: normalizeDiagnosticText(componentStack, 10000),
      source,
      path: normalizeDiagnosticText(path, 512),
      method: normalizeDiagnosticText(method, 16)?.toUpperCase(),
      statusCode,
      userAgent: normalizeDiagnosticText(userAgent, 512),
      userId: authenticatedUserId,
      identityType: authenticatedUserId ? "authenticated" : "anonymous"
    });

    void incrementMetric(METRIC_KEYS.CLIENT_ERRORS_ACCEPTED).catch(() => {});
  } catch (error) {
    void incrementMetric(METRIC_KEYS.CLIENT_ERRORS_FAILED).catch(() => {});
    throw error;
  }

  return sendSuccess(res, { id: created._id }, 201, "Client error logged");
});
export const getClientErrors = asyncHandler(async (req, res) => {
  if (!validateQuery(req, res)) return;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 100);
  const query = buildClientErrorQuery(req.query);
  const [items, total] = await Promise.all([
    ClientErrorLog.find(query).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ClientErrorLog.countDocuments(query)
  ]);
  return sendSuccess(res, { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 } });
});

export const exportClientErrorsCsv = asyncHandler(async (req, res) => {
  if (!validateQuery(req, res)) return;
  const query = buildClientErrorQuery(req.query);
  const items = await ClientErrorLog.find(query).sort({ createdAt: -1, _id: -1 }).limit(MAX_EXPORT_RECORDS + 1).lean();
  const truncated = items.length > MAX_EXPORT_RECORDS;
  const exportItems = truncated ? items.slice(0, MAX_EXPORT_RECORDS) : items;
  const headers = ["createdAt", "source", "statusCode", "method", "path", "message", "userAgent"];
  const rows = exportItems.map((item) => [
    item.createdAt ? new Date(item.createdAt).toISOString() : "",
    item.source || "", item.statusCode || "", item.method || "", item.path || "", item.message || "", item.userAgent || ""
  ]);
  const csv = [headers.join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=\"client-error-logs-" + Date.now() + ".csv\"");
  res.setHeader("X-Export-Record-Limit", String(MAX_EXPORT_RECORDS));
  res.setHeader("X-Export-Truncated", String(truncated));
  return res.status(200).send(csv);
});