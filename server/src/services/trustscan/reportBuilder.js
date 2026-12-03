import {
  checkDomainSignals,
  checkReputationSignals,
  checkSecurityHeaders,
  runSslTlsCheck
} from "../trustScanSignals.js";
import {
  createChildAbortController,
  TRUSTSCAN_MAX_CONCURRENT_SCANS,
  TRUSTSCAN_SCAN_TIMEOUT_MS,
  AsyncSemaphore
} from "./networkUtils.js";
import { getTrustScanConfidence } from "./confidenceService.js";
import {
  buildDomainFactor,
  buildHeadersFactor,
  buildReputationFactor,
  buildSslFactor,
  createPlaceholderFactors
} from "./factorBuilders.js";
import { calculateScoreAndVerdict } from "./scoringService.js";
import { buildTrustScanSummary } from "./summaryService.js";

const TRUSTSCAN_CACHE_TTL_MS = 10 * 60 * 1000;
const signalCache = new Map();
const trustScanExecutionSemaphore = new AsyncSemaphore(TRUSTSCAN_MAX_CONCURRENT_SCANS);

const getCacheKey = (url) => {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
};

const getCachedSignals = (url) => {
  const entry = signalCache.get(getCacheKey(url));
  if (!entry) return null;

  if (Date.now() - entry.cachedAt > TRUSTSCAN_CACHE_TTL_MS) {
    signalCache.delete(getCacheKey(url));
    return null;
  }

  return entry.signals;
};

const buildCachedEvidence = ({ key, label, result }) =>
  buildEvidenceEvent({
    key,
    label,
    result,
    startedAtMs: Date.now(),
    endedAtMs: Date.now()
  });

const setCachedSignals = (url, signals) => {
  signalCache.set(getCacheKey(url), {
    cachedAt: Date.now(),
    signals
  });
};

const buildEvidenceEvent = ({ key, label, result, startedAtMs, endedAtMs }) => {
  let message = `${label} completed`;

  if (key === "ssl") {
    message = result.reason === "success" ? "TLS handshake passed" : "TLS handshake failed";
  } else if (key === "headers") {
    message = result.reason === "success" ? "Headers analyzed" : "Headers analysis failed";
  } else if (key === "dns") {
    message = result.reason === "success" ? "DNS resolved" : "DNS lookup failed";
  } else if (key === "reputation") {
    if (result.reason === "service_unavailable") {
      message = "Reputation source unavailable";
    } else if (result.reason === "api_error") {
      message = "Reputation lookup returned an API error";
    } else if (result.reason === "network_error") {
      message = "Reputation lookup encountered a network error";
    } else if (result.reason === "timeout") {
      message = "Reputation lookup timed out";
    } else if (result.listed) {
      message = "Reputation flagged by public feeds";
    } else {
      message = "Reputation checked";
    }
  }

  return {
    key,
    label,
    message,
    reason: result.reason || "success",
    status: result.grade || result.status || "success",
    durationMs: endedAtMs - startedAtMs,
    occurredAt: new Date(endedAtMs).toISOString()
  };
};

const runTimedSignal = async (key, label, signalRunner, scanStartTimeMs) => {
  const startedAtMs = Date.now();
  const result = await signalRunner();
  const endedAtMs = Date.now();

  return {
    result,
    evidence: buildEvidenceEvent({
      key,
      label,
      result,
      startedAtMs,
      endedAtMs
    })
  };
};

const getSafeSslResult = (result) => ({
  valid: Boolean(result?.valid),
  issuer: typeof result?.issuer === "string" ? result.issuer : "unknown",
  expiresAt: result?.expiresAt || null,
  daysRemaining: typeof result?.daysRemaining === "number" ? result.daysRemaining : null,
  reason: typeof result?.reason === "string" ? result.reason : "network_error",
  error: typeof result?.error === "string" ? result.error : null
});

const getSafeHeadersResult = (result) => ({
  present: Array.isArray(result?.present) ? result.present : [],
  missing: Array.isArray(result?.missing)
    ? result.missing
    : [
        "Content-Security-Policy",
        "Strict-Transport-Security",
        "X-Frame-Options",
        "Referrer-Policy",
        "X-Content-Type-Options"
      ],
  scoreDelta: typeof result?.scoreDelta === "number" ? result.scoreDelta : -25,
  grade: typeof result?.grade === "string" ? result.grade : "Poor",
  reason: typeof result?.reason === "string" ? result.reason : "network_error"
});

const getSafeDomainResult = (result) => ({
  resolves: Boolean(result?.resolves),
  mx: Boolean(result?.mx),
  ageDays: typeof result?.ageDays === "number" ? result.ageDays : null,
  nameservers: typeof result?.nameservers === "number" ? result.nameservers : 0,
  scoreDelta: typeof result?.scoreDelta === "number" ? result.scoreDelta : -15,
  grade: typeof result?.grade === "string" ? result.grade : "Suspicious",
  reason: typeof result?.reason === "string" ? result.reason : "network_error",
  checkedDomain: typeof result?.checkedDomain === "string" ? result.checkedDomain : null
});

const getSafeReputationResult = (result, url) => ({
  listed: Boolean(result?.listed),
  scoreDelta: typeof result?.scoreDelta === "number" ? result.scoreDelta : 0,
  source: typeof result?.source === "string" ? result.source : "Google Safe Browsing",
  grade: typeof result?.grade === "string" ? result.grade : "Unknown",
  reason: typeof result?.reason === "string" ? result.reason : "service_unavailable",
  detail: typeof result?.detail === "string"
    ? result.detail
    : "Reputation lookup unavailable.",
  checkedUrl: typeof result?.checkedUrl === "string" ? result.checkedUrl : url,
  error: typeof result?.error === "string" ? result.error : null
});

const executeSignals = async (job) => {
  const cached = getCachedSignals(job.url);
  if (cached) {
    const cachedSignals = {
      ...cached,
      ssl: { ...cached.ssl },
      headers: { ...cached.headers },
      domain: { ...cached.domain },
      reputation: {
        ...cached.reputation,
        checkedUrl: job.url
      }
    };

    return {
      ...cachedSignals,
      scanEvidence: [
        buildCachedEvidence({
          key: "ssl",
          label: "TLS handshake",
          result: cachedSignals.ssl
        }),
        buildCachedEvidence({
          key: "headers",
          label: "Headers analyzed",
          result: cachedSignals.headers
        }),
        buildCachedEvidence({
          key: "dns",
          label: "DNS resolved",
          result: cachedSignals.domain
        }),
        buildCachedEvidence({
          key: "reputation",
          label: "Reputation source",
          result: cachedSignals.reputation
        })
      ]
    };
  }

  const scanStartTime = Date.now();
  const { controller, cleanup } = createChildAbortController(
    null,
    TRUSTSCAN_SCAN_TIMEOUT_MS
  );
  let releaseScanSlot;

  try {
    releaseScanSlot = await trustScanExecutionSemaphore.acquire(controller.signal);

    const [sslResult, headersResult, domainResult, reputationResult] = await Promise.all([
      runTimedSignal(
        "ssl",
        "TLS handshake",
        () => runSslTlsCheck(job.url, controller.signal),
        scanStartTime
      ),
      runTimedSignal(
        "headers",
        "Headers analyzed",
        () => checkSecurityHeaders(job.url, controller.signal),
        scanStartTime
      ),
      runTimedSignal(
        "dns",
        "DNS resolved",
        () => checkDomainSignals(job.url, controller.signal),
        scanStartTime
      ),
      runTimedSignal(
        "reputation",
        "Reputation source",
        () => checkReputationSignals(job.url, controller.signal),
        scanStartTime
      )
    ]);

    const signals = {
      ssl: getSafeSslResult(sslResult.result),
      headers: getSafeHeadersResult(headersResult.result),
      domain: getSafeDomainResult(domainResult.result),
      reputation: getSafeReputationResult(reputationResult.result, job.url)
    };

    setCachedSignals(job.url, signals);

    return {
      ...signals,
      scanEvidence: [
        sslResult.evidence,
        headersResult.evidence,
        domainResult.evidence,
        reputationResult.evidence
      ].sort(
        (left, right) =>
          new Date(left.occurredAt).getTime() - new Date(right.occurredAt).getTime()
      )
    };
  } finally {
    controller.abort();
    cleanup();
    releaseScanSlot?.();
  }
};

export const buildTrustScanReportPayload = async (job) => {
  const scanStartTime = Date.now();
  const signals = await executeSignals(job);

  const { ssl, headers, domain, reputation, scanEvidence } = signals;
  const factors = [
    buildSslFactor(ssl),
    buildHeadersFactor(headers),
    buildDomainFactor(domain),
    buildReputationFactor(reputation),
    ...createPlaceholderFactors()
  ];
  const { score, verdict } = calculateScoreAndVerdict(factors);

  return {
    jobId: job._id,
    userId: job.userId,
    url: job.url,
    normalizedDomain: job.normalizedDomain,
    score,
    verdict,
    confidence: getTrustScanConfidence({ ssl, headers, domain, reputation }),
    factors,
    summary: buildTrustScanSummary({ ssl, headers, domain, reputation }),
    scanDurationMs: Date.now() - scanStartTime,
    scanEvidence,
    scanMetadata: {
      ssl: { reason: ssl.reason || "success" },
      headers: { reason: headers.reason || "success" },
      domain: { reason: domain.reason || "success" },
      reputation: { reason: reputation.reason || "success" }
    }
  };
};

export const clearTrustScanSignalCache = () => {
  signalCache.clear();
};
