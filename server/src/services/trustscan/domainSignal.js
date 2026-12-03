import { Resolver } from "dns/promises";
import {
  withOutboundSlot
} from "./networkUtils.js";
import { lookupDomainAgeDays } from "./rdapService.js";
import { getRegistrableDomain, normalizeTarget } from "./urlUtils.js";

const DNS_TIMEOUT_MS = 3500;
const NX_DOMAIN_ERROR_CODES = new Set(["ENOTFOUND", "ENODATA", "EAI_NONAME"]);
const NO_DATA_ERROR_CODES = new Set(["ENODATA", "EAI_NODATA", "EAI_NONAME"]);

const getAbortReason = (signal) => {
  const reason = signal?.reason;

  if (reason?.code === "ERR_TRUSTSCAN_ABORTED" || reason?.name === "AbortError") {
    return reason;
  }

  return Object.assign(new Error(
    reason?.message || "TrustScan operation aborted"
  ), {
    name: "AbortError",
    code: "ERR_TRUSTSCAN_ABORTED"
  });
};

const withCancellableResolver = async (operation, signal) => {
  const resolver = new Resolver({
    timeout: DNS_TIMEOUT_MS,
    tries: 1
  });

  const onAbort = () => resolver.cancel();

  if (signal?.aborted) {
    resolver.cancel();
    throw getAbortReason(signal);
  }

  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const result = await operation(resolver);

    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    return result;
  } catch (error) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    resolver.cancel();
  }
};

const safePrimaryLookup = async (hostname, signal) => {
  try {
    const result = await withOutboundSlot(
      () => withCancellableResolver(async (resolver) => {
        const results = await Promise.allSettled([
          resolver.resolve4(hostname),
          resolver.resolve6(hostname)
        ]);

        const addresses = [];
        const errors = [];

        results.forEach((result, index) => {
          if (result.status === "fulfilled") {
            const family = index === 0 ? 4 : 6;
            addresses.push(
              ...result.value.map((address) => ({ address, family }))
            );
          } else {
            errors.push(result.reason);
          }
        });

        if (addresses.length > 0) {
          return {
            addresses: [...new Map(
              addresses.map((entry) => [entry.address, entry])
            ).values()],
            errorType: null,
            errorCode: null
          };
        }

        const meaningfulError = errors.find(
          (error) => !NO_DATA_ERROR_CODES.has(error?.code)
        );

        if (meaningfulError) {
          throw meaningfulError;
        }

        const noDataError = errors.find((error) => error?.code);
        throw noDataError || Object.assign(
          new Error("Hostname did not resolve"),
          { code: "ENODATA" }
        );
      }),
      signal
    );

    return {
      resolves: result.addresses.length > 0,
      addresses: result.addresses,
      errorType: null,
      errorCode: null
    };
  } catch (error) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    const errorCode = typeof error?.code === "string" ? error.code : null;
    const isTimeout = ["TIMEOUT", "ETIMEDOUT", "EAI_AGAIN"].includes(errorCode) ||
      /timed out|timeout/i.test(error?.message || "");

    return {
      resolves: false,
      addresses: [],
      errorType: isTimeout
        ? "resolver_unavailable"
        : NX_DOMAIN_ERROR_CODES.has(errorCode)
          ? "nxdomain"
          : "lookup_error",
      errorCode
    };
  }
};

const safeDnsLookup = async (lookupMethod, hostname, signal) => {
  try {
    const records = await withOutboundSlot(
      () => withCancellableResolver(
        (resolver) => resolver[lookupMethod](hostname),
        signal
      ),
      signal
    );

    return {
      records: Array.isArray(records) ? records : [],
      errorType: null,
      errorCode: null
    };
  } catch (error) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }

    const errorCode = typeof error?.code === "string" ? error.code : null;
    const isTimeout = ["TIMEOUT", "ETIMEDOUT", "EAI_AGAIN"].includes(errorCode) ||
      /timed out|timeout/i.test(error?.message || "");

    return {
      records: [],
      errorType: isTimeout ? "timeout" : "lookup_error",
      errorCode
    };
  }
};

const getDnsRecords = async (hostname, signal) => {
  const lookupDomain = getRegistrableDomain(hostname) || hostname;

  const [lookupResult, mxResult, nsResult, ageResult] = await Promise.all([
    safePrimaryLookup(hostname, signal),
    safeDnsLookup("resolveMx", lookupDomain, signal),
    safeDnsLookup("resolveNs", lookupDomain, signal),
    lookupDomainAgeDays(lookupDomain, signal)
  ]);

  const lookupAddresses = lookupResult.addresses;
  const mxRecords = mxResult.records;
  const nsRecords = nsResult.records;
  const resolves = lookupResult.resolves;

  const isNxDomain = !resolves && NX_DOMAIN_ERROR_CODES.has(lookupResult.errorCode);
  const hasEnvironmentDnsIssue = !resolves &&
    Boolean(lookupResult.errorType) &&
    !isNxDomain;

  return {
    lookupDomain,
    resolves,
    mx: mxRecords.length > 0,
    ageDays: ageResult?.ageDays ?? null,
    ageReason: ageResult?.reason || "not_found",
    nameservers: nsRecords.length,
    isNxDomain,
    hasEnvironmentDnsIssue,
    lookupAddresses,
    mxRecords,
    nsRecords
  };
};

export const checkDomainSignals = async (rawUrl, signal) => {
  try {
    const { hostname } = normalizeTarget(rawUrl);
    const records = await getDnsRecords(hostname, signal);

    let scoreDelta = 0;

    if (records.resolves) {
      scoreDelta += 5;
    }

    if (records.isNxDomain) {
      scoreDelta -= 40;
    }

    if (!records.hasEnvironmentDnsIssue && typeof records.ageDays === "number") {
      if (records.ageDays < 30) {
        scoreDelta -= 20;
      } else if (records.ageDays >= 730) {
        scoreDelta += 10;
      }
    }

    if (records.hasEnvironmentDnsIssue) {
      scoreDelta = 0;
    }

    scoreDelta = Math.max(-40, Math.min(20, scoreDelta));

    let grade = "Neutral";
    if (records.isNxDomain) {
      grade = "Broken";
    } else if (typeof records.ageDays === "number" && records.ageDays < 30) {
      grade = "Suspicious";
    } else if (scoreDelta <= -20) {
      grade = "Suspicious";
    } else if (scoreDelta >= 10) {
      grade = "Strong";
    } else if (scoreDelta >= 5) {
      grade = "Fair";
    } else if (!records.resolves && records.hasEnvironmentDnsIssue) {
      grade = "Neutral";
    } else {
      grade = "Fair";
    }

    return {
      resolves: records.resolves,
      mx: records.mx,
      ageDays: records.ageDays,
      ageReason: records.ageReason,
      nameservers: records.nameservers,
      scoreDelta,
      grade,
      checkedDomain: records.lookupDomain.toLowerCase(),
      records: {
        lookup: records.lookupAddresses,
        mx: records.mxRecords,
        ns: records.nsRecords
      },
      reason: records.hasEnvironmentDnsIssue
        ? "environment_dns_unavailable"
        : records.isNxDomain
          ? "nxdomain"
          : "success"
    };
  } catch (error) {
    return {
      resolves: false,
      mx: false,
      ageDays: null,
      ageReason: "unavailable",
      nameservers: 0,
      scoreDelta: 0,
      grade: "Neutral",
      checkedDomain: null,
      error: error.message || "Domain signal check failed",
      reason: error?.code === "ERR_TRUSTSCAN_ABORTED" || error?.name === "AbortError"
        ? "timeout"
        : "network_error"
    };
  }
};
