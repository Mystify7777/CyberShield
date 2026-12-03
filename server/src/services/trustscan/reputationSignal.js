import { normalizeTarget } from "./urlUtils.js";
import {
  fetchJsonWithBounds,
  TRUSTSCAN_MAX_RESPONSE_BYTES
} from "./networkUtils.js";

const GOOGLE_SAFE_BROWSING_SOURCE = "Google Safe Browsing";
const GOOGLE_SAFE_BROWSING_ENDPOINT = "https://safebrowsing.googleapis.com/v4/threatMatches:find";
const REPUTATION_TIMEOUT_MS = 5000;

const buildRequestBody = (url) => ({
  client: {
    clientId: "cybershield",
    clientVersion: "1.0.0"
  },
  threatInfo: {
    threatTypes: [
      "MALWARE",
      "SOCIAL_ENGINEERING",
      "UNWANTED_SOFTWARE",
      "POTENTIALLY_HARMFUL_APPLICATION"
    ],
    platformTypes: ["ANY_PLATFORM"],
    threatEntryTypes: ["URL"],
    threatEntries: [{ url }]
  }
});

export const checkReputationSignals = async (rawUrl, signal) => {
  try {
    const { url } = normalizeTarget(rawUrl);
    const apiKey = process.env.GOOGLE_SAFE_BROWSING_API_KEY;

    if (!apiKey || typeof fetch !== "function") {
      return {
        listed: false,
        source: GOOGLE_SAFE_BROWSING_SOURCE,
        scoreDelta: 0,
        grade: "Unknown",
        checkedUrl: url,
        detail: "Google Safe Browsing API key is not configured.",
        reason: "service_unavailable"
      };
    }

    const response = await fetchJsonWithBounds(
      `${GOOGLE_SAFE_BROWSING_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify(buildRequestBody(url))
      },
      {
        signal,
        timeoutMs: REPUTATION_TIMEOUT_MS,
        maxResponseBytes: TRUSTSCAN_MAX_RESPONSE_BYTES
      }
    );

    if (!response.ok) {
      return {
        listed: false,
        source: GOOGLE_SAFE_BROWSING_SOURCE,
        scoreDelta: 0,
        grade: "Unknown",
        checkedUrl: url,
        detail: `Google Safe Browsing lookup failed with status ${response.status}.`,
        reason: "api_error"
      };
    }

    const payload = await response.json();
    const matches = Array.isArray(payload?.matches) ? payload.matches : [];

    if (matches.length > 0) {
      return {
        listed: true,
        source: GOOGLE_SAFE_BROWSING_SOURCE,
        scoreDelta: -60,
        grade: "Flagged",
        checkedUrl: url,
        detail: `${matches.length} threat match(es) reported by Google Safe Browsing.`,
        reason: "success"
      };
    }

    return {
      listed: false,
      source: GOOGLE_SAFE_BROWSING_SOURCE,
      scoreDelta: 0,
      grade: "Clean",
      checkedUrl: url,
      detail: "No Google Safe Browsing matches found.",
      reason: "success"
    };
  } catch (error) {
    return {
      listed: false,
      source: GOOGLE_SAFE_BROWSING_SOURCE,
      scoreDelta: 0,
      grade: "Unknown",
      checkedUrl: null,
      detail: "Reputation lookup failed.",
      reason: error?.code === "ERR_TRUSTSCAN_ABORTED" || error?.name === "AbortError"
        ? "timeout"
        : "network_error",
      error: error.message || "Reputation lookup failed"
    };
  }
};
