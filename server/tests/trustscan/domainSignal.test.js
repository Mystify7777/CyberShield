import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  Resolver: vi.fn(),
  resolver: null,
  withOutboundSlot: vi.fn(),
  lookupDomainAgeDays: vi.fn(),
  normalizeTarget: vi.fn(),
  getRegistrableDomain: vi.fn()
}));

vi.mock("dns/promises", () => ({
  Resolver: mocks.Resolver
}));

vi.mock("../../src/services/trustscan/networkUtils.js", () => ({
  withOutboundSlot: mocks.withOutboundSlot
}));

vi.mock("../../src/services/trustscan/rdapService.js", () => ({
  lookupDomainAgeDays: mocks.lookupDomainAgeDays
}));

vi.mock("../../src/services/trustscan/urlUtils.js", () => ({
  normalizeTarget: mocks.normalizeTarget,
  getRegistrableDomain: mocks.getRegistrableDomain
}));

import { checkDomainSignals } from "../../src/services/trustscan/domainSignal.js";

describe("checkDomainSignals", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.normalizeTarget.mockReturnValue({ hostname: "www.example.com" });
    mocks.getRegistrableDomain.mockReturnValue("example.com");
    mocks.withOutboundSlot.mockImplementation(async (operation) => operation());

    const resolver = {
      resolve4: vi.fn().mockResolvedValue(["8.8.8.8"]),
      resolve6: vi.fn().mockResolvedValue([]),
      resolveMx: vi.fn().mockResolvedValue([]),
      resolveNs: vi.fn().mockResolvedValue([]),
      cancel: vi.fn()
    };

    mocks.resolver = resolver;
    mocks.Resolver.mockImplementation(function ResolverMock() { return mocks.resolver; });
    mocks.lookupDomainAgeDays.mockResolvedValue({
      ageDays: null,
      reason: "not_found"
    });
  });

  it("marks domain resolved when DNS succeeds", async () => {
    const resolver = mocks.resolver;
    resolver?.resolve4.mockResolvedValue(["1.2.3.4"]);
    resolver?.resolveMx.mockResolvedValue([
      { exchange: "mail.example.com", priority: 10 }
    ]);
    resolver?.resolveNs.mockResolvedValue(["ns1.example.com", "ns2.example.com"]);
    mocks.lookupDomainAgeDays.mockResolvedValue({
      ageDays: 1000,
      reason: "success"
    });

    const result = await checkDomainSignals("https://www.example.com");

    expect(result.resolves).toBe(true);
    expect(result.mx).toBe(true);
    expect(result.scoreDelta).toBe(15);
    expect(result.grade).toBe("Strong");
    expect(result.checkedDomain).toBe("example.com");
    expect(result.ageReason).toBe("success");
    expect(result.reason).toBe("success");
  });

  it("returns neutral when local resolver is unavailable", async () => {
    const resolver = mocks.resolver;
    resolver.resolve4.mockRejectedValue(
      Object.assign(new Error("Operation timed out"), { code: "TIMEOUT" })
    );
    resolver.resolve6.mockRejectedValue(
      Object.assign(new Error("Operation timed out"), { code: "TIMEOUT" })
    );

    const result = await checkDomainSignals("https://www.example.com");

    expect(result.resolves).toBe(false);
    expect(result.scoreDelta).toBe(0);
    expect(result.grade).toBe("Neutral");
    expect(result.reason).toBe("environment_dns_unavailable");
  });

  it("returns broken when lookup indicates NXDOMAIN", async () => {
    const resolver = mocks.resolver;
    resolver.resolve4.mockRejectedValue(
      Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" })
    );
    resolver.resolve6.mockRejectedValue(
      Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" })
    );

    const result = await checkDomainSignals("https://www.example.com");

    expect(result.resolves).toBe(false);
    expect(result.scoreDelta).toBe(-40);
    expect(result.grade).toBe("Broken");
    expect(result.reason).toBe("nxdomain");
  });

  it("keeps MX/NS optional when lookup succeeds", async () => {
    const resolver = mocks.Resolver.mock.results[0].value;
    resolver.resolve4.mockResolvedValue(["8.8.8.8"]);
    resolver.resolve6.mockResolvedValue([]);
    resolver.resolveMx.mockResolvedValue([]);
    resolver.resolveNs.mockResolvedValue([]);
    mocks.lookupDomainAgeDays.mockResolvedValue({
      ageDays: 400,
      reason: "success"
    });

    const result = await checkDomainSignals("https://www.example.com");

    expect(result.resolves).toBe(true);
    expect(result.mx).toBe(false);
    expect(result.nameservers).toBe(0);
    expect(result.scoreDelta).toBe(5);
    expect(result.grade).toBe("Fair");
    expect(result.reason).toBe("success");
  });

  it("propagates parent abort as a timeout and cancels the resolver", async () => {
    const resolver = mocks.Resolver.mock.results[0].value;
    const controller = new AbortController();

    let rejectResolve4;
    let rejectResolve6;
    const pending4 = new Promise((_, reject) => {
      rejectResolve4 = reject;
    });
    const pending6 = new Promise((_, reject) => {
      rejectResolve6 = reject;
    });

    resolver.resolve4.mockImplementation(() => pending4);
    resolver.resolve6.mockImplementation(() => pending6);
    resolver.cancel.mockImplementation(() => {
      rejectResolve4(Object.assign(new Error("DNS query cancelled"), { code: "ECANCELLED" }));
      rejectResolve6(Object.assign(new Error("DNS query cancelled"), { code: "ECANCELLED" }));
    });

    const promise = checkDomainSignals("https://www.example.com", controller.signal);
    controller.abort(new Error("scan timed out"));

    const result = await promise;

    expect(resolver.cancel).toHaveBeenCalled();
    expect(result.reason).toBe("timeout");
    expect(result.scoreDelta).toBe(0);
  });
});
