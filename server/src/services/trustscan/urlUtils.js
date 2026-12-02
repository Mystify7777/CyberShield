import dns from "dns";
import { isIP } from "net";
import { promises as dnsPromises } from "dns";

const DNS_TIMEOUT_MS = 3500;

const IPV4_SPECIAL_RANGES = [
  [0x00000000, 8], // "this network"
  [0x0a000000, 8], // private
  [0x64400000, 10], // shared address space
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local
  [0xac100000, 12], // private
  [0xc0000000, 24], // IETF protocol assignments
  [0xc0000200, 24], // TEST-NET-1
  [0xc0000220, 27], // IETF protocol assignments
  [0xc0000260, 26], // IETF protocol assignments
  [0xc00002e0, 28], // IETF protocol assignments
  [0xc0000800, 24], // IETF protocol assignments
  [0xc0a80000, 16], // private
  [0xc0120000, 24], // deprecated 6to4 anycast
  [0xc6120000, 15], // benchmark
  [0xc6336400, 24], // TEST-NET-2
  [0xcb007100, 24], // TEST-NET-3
  [0xe0000000, 4], // multicast
  [0xf0000000, 4] // reserved
];

const IPV6_SPECIAL_RANGES = [
  ["00000000000000000000000000000000", 128], // unspecified
  ["00000000000000000000000000000001", 128], // loopback
  ["fc000000000000000000000000000000", 7], // unique local
  ["fe800000000000000000000000000000", 10], // link-local
  ["ff000000000000000000000000000000", 8], // multicast
  ["00000000000000000000000000000000", 96], // IPv4-compatible IPv6
  ["0064ff9b000000000000000000000000", 96], // NAT64 well-known prefix
  ["0064ff9b000100000000000000000000", 48], // NAT64 local-use prefix
  ["20010000000000000000000000000000", 32], // Teredo
  ["20020000000000000000000000000000", 16], // 6to4
  ["20010db8000000000000000000000000", 32], // documentation
  ["20010002000000000000000000000000", 48], // benchmarking
  ["20010010000000000000000000000000", 28], // legacy ORCHID
  ["20010020000000000000000000000000", 28] // ORCHIDv2
];

const ipToInteger = (address) => {
  const octets = address.split(".").map(Number);

  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return null;
  }

  return octets.reduce((value, octet) => value * 256 + octet, 0);
};

const matchesIpv4Range = (value, network, prefixLength) => {
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return (value >>> 0 & mask) === (network >>> 0 & mask);
};

const expandIpv6 = (address) => {
  let normalized = address.toLowerCase();

  if (normalized.includes(".")) {
    const lastColon = normalized.lastIndexOf(":");
    if (lastColon < 0) return null;

    const ipv4 = ipToInteger(normalized.slice(lastColon + 1));
    if (ipv4 === null) return null;

    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }

  if ((normalized.match(/:/g) || []).length < 2) {
    return null;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];

  if (left.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  if (right.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;

  const missing = 8 - left.length - right.length;

  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  return [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right
  ]
    .map((part) => part.padStart(4, "0"))
    .join("");
};

const matchesIpv6Range = (address, networkHex, prefixLength) => {
  const value = BigInt(`0x${address}`);
  const network = BigInt(`0x${networkHex}`);
  const shift = BigInt(128 - prefixLength);

  return shift === 0n ? value === network : (value >> shift) === (network >> shift);
};

export const isNonPublicIp = (address) => {
  const family = isIP(address);

  if (family === 4) {
    const value = ipToInteger(address);
    return value === null || IPV4_SPECIAL_RANGES.some(([network, prefix]) =>
      matchesIpv4Range(value, network, prefix)
    );
  }

  if (family === 6) {
    const normalized = expandIpv6(address);

    if (!normalized) return true;

    if (normalized.startsWith("00000000000000000000ffff")) {
      const mappedIpv4 = [
        Number.parseInt(normalized.slice(24, 26), 16),
        Number.parseInt(normalized.slice(26, 28), 16),
        Number.parseInt(normalized.slice(28, 30), 16),
        Number.parseInt(normalized.slice(30, 32), 16)
      ].join(".");
      return isNonPublicIp(mappedIpv4);
    }

    return IPV6_SPECIAL_RANGES.some(([network, prefix]) =>
      matchesIpv6Range(normalized, network, prefix)
    );
  }

  return true;
};

const resolveHostname = async (hostname) => {
  const lookupPromise = dnsPromises.lookup(hostname, {
    all: true,
    verbatim: true
  });

  let timeoutId;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("DNS resolution timed out")), DNS_TIMEOUT_MS);
  });

  try {
    const addresses = await Promise.race([lookupPromise, timeoutPromise]);

    return [
      ...new Map(addresses.map(({ address, family }) => [address, { address, family }])).values()
    ];
  } finally {
    clearTimeout(timeoutId);
  }
};

export const normalizeTarget = (rawUrl) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("A valid HTTP(S) URL is required");
  }

  const trimmedUrl = rawUrl.trim();
  const hasExplicitProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmedUrl);
  const parsed = new URL(hasExplicitProtocol ? trimmedUrl : `https://${trimmedUrl}`);

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https URLs are supported");
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not supported");
  }

  return {
    url: parsed.toString(),
    hostname: parsed.hostname,
    protocol: parsed.protocol,
    pathname: parsed.pathname,
    search: parsed.search,
    port: parsed.port ? Number(parsed.port) : parsed.protocol === "http:" ? 80 : 443
  };
};

export const validateTarget = async (rawUrl) => {
  const target = normalizeTarget(rawUrl);

  if (isIP(target.hostname)) {
    if (isNonPublicIp(target.hostname)) {
      throw new Error("Target address is not publicly routable");
    }

    return {
      ...target,
      addresses: [{ address: target.hostname, family: isIP(target.hostname) }]
    };
  }

  const addresses = await resolveHostname(target.hostname);

  if (addresses.length === 0) {
    throw new Error("Target hostname did not resolve");
  }

  if (addresses.some(({ address }) => isNonPublicIp(address))) {
    throw new Error("Target hostname resolves to a non-public address");
  }

  return {
    ...target,
    addresses
  };
};

export const createPinnedLookup = (target) => {
  const [selectedAddress] = target.addresses;

  return (_hostname, _options, callback) => {
    callback(null, selectedAddress.address, selectedAddress.family);
  };
};

export const getRegistrableDomain = (hostname) => {
  if (!hostname || isIP(hostname)) {
    return null;
  }

  const parts = hostname.toLowerCase().split(".").filter(Boolean);

  if (parts.length < 2) {
    return null;
  }

  if (parts.length === 2) {
    return parts.join(".");
  }

  const commonSecondLevelTlds = new Set([
    "co.uk",
    "org.uk",
    "ac.uk",
    "gov.uk",
    "co.jp",
    "com.au",
    "net.au",
    "org.au",
    "co.nz",
    "com.br",
    "com.mx",
    "com.tr",
    "co.in",
    "firm.in",
    "net.in",
    "org.in",
    "gen.in"
  ]);

  const lastTwo = parts.slice(-2).join(".");
  if (commonSecondLevelTlds.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }

  if (parts[0] === "www" && parts.length >= 3) {
    return parts.slice(-2).join(".");
  }

  return lastTwo;
};
