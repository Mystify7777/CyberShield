import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn()
}));

vi.mock("dns", () => ({
  default: {
    promises: {
      lookup: mocks.lookup
    }
  },
  promises: {
    lookup: mocks.lookup
  }
}));

import {
  createPinnedLookup,
  isNonPublicIp,
  normalizeTarget,
  validateTarget
} from "../../src/services/trustscan/urlUtils.js";

describe("TrustScan target policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["127.0.0.1", true],
    ["10.0.0.1", true],
    ["172.16.0.1", true],
    ["192.168.1.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["224.0.0.1", true],
    ["198.18.0.1", true],
    ["8.8.8.8", false],
    ["1.1.1.1", false],
    ["2001:db8::1", true],
    ["::1", true],
    ["fc00::1", true],
    ["fe80::1", true],
    ["ff02::1", true],
    ["::ffff:127.0.0.1", true],
    ["::192.168.1.1", true],
    ["2002:c0a8:0101::1", true],
    ["2001:0000:4136:e378::1", true],
    ["64:ff9b::c0a8:0101", true],
    ["2001:4860:4860::8888", false]
  ])("classifies %s as non-public=%s", (address, expected) => {
    expect(isNonPublicIp(address)).toBe(expected);
  });

  it("rejects unsupported protocols and embedded credentials", () => {
    expect(() => normalizeTarget("ftp://example.com")).toThrow(
      "Only http and https URLs are supported"
    );
    expect(() => normalizeTarget("https://user:pass@example.com")).toThrow(
      "URLs with embedded credentials are not supported"
    );
  });

  it("rejects an IP literal before any DNS lookup", async () => {
    await expect(validateTarget("http://127.0.0.1:8080")).rejects.toThrow(
      "Target address is not publicly routable"
    );
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("rejects mixed public and private DNS answers", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ]);

    await expect(validateTarget("https://example.com")).rejects.toThrow(
      "Target hostname resolves to a non-public address"
    );
  });

  it("pins the connection to a validated public address", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "93.184.216.35", family: 4 }
    ]);

    const target = await validateTarget("https://example.com");
    const lookup = createPinnedLookup(target);
    const callback = vi.fn();

    lookup("example.com", {}, callback);

    expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  });
});
