import { getRegistrableDomain } from "./urlUtils.js";
import {
  fetchJsonWithBounds,
  TRUSTSCAN_MAX_RESPONSE_BYTES
} from "./networkUtils.js";

const AGE_LOOKUP_TIMEOUT_MS = 5000;
const MS_PER_DAY = 1000 * 60 * 60 * 24;

const getReason = (error) => (
  error?.code === "ERR_TRUSTSCAN_ABORTED" || error?.name === "AbortError"
    ? "timeout"
    : "network_error"
);

export const lookupDomainAgeDays = async (hostname, signal) => {
  const lookupDomain = getRegistrableDomain(hostname);

  if (!lookupDomain) {
    return {
      ageDays: null,
      reason: "not_found"
    };
  }

  if (typeof fetch !== "function") {
    return {
      ageDays: null,
      reason: "service_unavailable"
    };
  }

  try {
    const response = await fetchJsonWithBounds(
      "https://rdap.org/domain/" + encodeURIComponent(lookupDomain),
      {
        headers: {
          accept: "application/rdap+json, application/json"
        }
      },
      {
        signal,
        timeoutMs: AGE_LOOKUP_TIMEOUT_MS,
        maxResponseBytes: TRUSTSCAN_MAX_RESPONSE_BYTES
      }
    );

    if (!response.ok) {
      return {
        ageDays: null,
        reason: "api_error",
        status: response.status
      };
    }

    const payload = await response.json();
    const events = Array.isArray(payload?.events) ? payload.events : [];
    const registrationEvent = events.find((event) => {
      const action = String(event?.eventAction || "").toLowerCase();
      return action === "registration" || action === "registered" || action === "creation";
    });

    const eventDate = registrationEvent?.eventDate
      ? new Date(registrationEvent.eventDate)
      : null;

    if (!eventDate || Number.isNaN(eventDate.getTime())) {
      return {
        ageDays: null,
        reason: "not_found"
      };
    }

    return {
      ageDays: Math.max(0, Math.floor((Date.now() - eventDate.getTime()) / MS_PER_DAY)),
      reason: "success"
    };
  } catch (error) {
    return {
      ageDays: null,
      reason: getReason(error),
      error: error.message || "RDAP lookup failed"
    };
  }
};
