import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchJsonWithBounds: vi.fn(),
  getRegistrableDomain: vi.fn()
}));

vi.mock("./networkUtils.js", () => ({
  fetchJsonWithBounds: mocks.fetchJsonWithBounds,
  TRUSTSCAN_MAX_RESPONSE_BYTES: 256 * 1024
}));

vi.mock("./urlUtils.js", () => ({
  getRegistrableDomain: mocks.getRegistrableDomain
}));

import { lookupDomainAgeDays } from "./rdapService.js";

describe("lookupDomainAgeDays", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRegistrableDomain.mockReturnValue("example.com");
  });

  it("returns explicit timeout evidence when RDAP is aborted", async () => {
    mocks.fetchJsonWithBounds.mockRejectedValue(
      Object.assign(new Error("TrustScan operation timed out"), {
        name: "AbortError",
        code: "ERR_TRUSTSCAN_ABORTED"
      })
    );

    await expect(
      lookupDomainAgeDays("example.com", new AbortController().signal)
    ).resolves.toMatchObject({
      ageDays: null,
      reason: "timeout"
    });
  });

  it("returns API error evidence without treating it as missing registration data", async () => {
    mocks.fetchJsonWithBounds.mockResolvedValue({
      ok: false,
      status: 503
    });

    await expect(
      lookupDomainAgeDays("example.com")
    ).resolves.toEqual({
      ageDays: null,
      reason: "api_error",
      status: 503
    });
  });

  it("returns registration age only for a valid registration event", async () => {
    mocks.fetchJsonWithBounds.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        events: [{
          eventAction: "registration",
          eventDate: "2020-01-01T00:00:00Z"
        }]
      })
    });

    const result = await lookupDomainAgeDays("example.com");

    expect(result.ageDays).toBeGreaterThan(2000);
    expect(result.reason).toBe("success");
  });
});
