import express from "express";
import rateLimit from "express-rate-limit";
import { body, query } from "express-validator";
import { exportClientErrorsCsv, getClientErrors, logClientError } from "../controllers/systemController.js";
import { optionalProtect, protect } from "../middlewares/authMiddleware.js";
import { adminOnly } from "../middlewares/roleMiddleware.js";
import { incrementMetric, METRIC_KEYS } from "../utils/metrics.js";

const router = express.Router();
const startedAt = Date.now();

const clientErrorLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many client error reports",
    code: "CLIENT_ERROR_RATE_LIMITED"
  },
  handler: (req, res, _next, options) => {
    void incrementMetric(METRIC_KEYS.CLIENT_ERRORS_RATE_LIMITED).catch(() => {});
    return res.status(options.statusCode).json(options.message);
  }
});

const allowedClientErrorFields = new Set([
  "message", "stack", "componentStack", "source", "path",
  "method", "statusCode", "userAgent"
]);

const rejectUnknownClientErrorFields = (req, res, next) => {
  const unknownFields = Object.keys(req.body || {}).filter(
    (field) => !allowedClientErrorFields.has(field)
  );

  if (unknownFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: "Unknown diagnostic fields",
      code: "DIAGNOSTIC_UNKNOWN_FIELD",
      errors: unknownFields.map((field) => ({
        path: field,
        msg: "Field is not allowed"
      }))
    });
  }

  return next();
};

const clientErrorValidators = [
  body("message").isString().trim().isLength({ min: 1, max: 2000 }),
  body("stack").optional().isString().isLength({ max: 10000 }),
  body("componentStack").optional().isString().isLength({ max: 10000 }),
  body("source").optional().isIn(["UI", "API"]),
  body("path").optional().isString().isLength({ max: 512 }),
  body("method").optional().isString().isIn([
    "GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"
  ]),
  body("statusCode").optional().isInt({ min: 100, max: 599 }),
  body("userAgent").optional().isString().isLength({ max: 512 })
];

const clientErrorQueryValidators = [
  query("source").optional().isIn(["UI", "API"]),
  query("statusCode").optional().isInt({ min: 100, max: 599 }),
  query("q").optional().isString().isLength({ max: 100 }),
  query("fromDate").optional().matches(/^\\d{4}-\\d{2}-\\d{2}$/).isISO8601({ strict: true }),
  query("toDate").optional().matches(/^\\d{4}-\\d{2}-\\d{2}$/).isISO8601({ strict: true }),
  query("range").optional().isIn(["24h", "7d"]),
  query("type").optional().isIn(["5xx"]),
  query("page").optional().isInt({ min: 1 }),
  query("limit").optional().isInt({ min: 1, max: 100 })
];

router.get("/health", (req, res) => res.status(200).json({ status: "ok" }));
router.get("/version", (req, res) => res.status(200).json({
  version: process.env.APP_VERSION || process.env.npm_package_version || "unknown"
}));
router.get("/uptime", (req, res) => {
  const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);
  res.status(200).json({
    uptimeSeconds,
    startedAt: new Date(startedAt).toISOString()
  });
});

router.get("/client-errors", protect, adminOnly, clientErrorQueryValidators, getClientErrors);
router.get("/client-errors/export", protect, adminOnly, clientErrorQueryValidators, exportClientErrorsCsv);

router.post(
  "/client-errors",
  clientErrorLimiter,
  optionalProtect,
  rejectUnknownClientErrorFields,
  clientErrorValidators,
  logClientError
);

export default router;
