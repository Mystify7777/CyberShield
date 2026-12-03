import { describe, expect, it } from "vitest";
import {
  buildHeadersFactor,
  buildSslFactor
} from "./factorBuilders.js";

describe("TrustScan unavailable evidence", () => {
  it("does not score a TLS timeout as an invalid certificate", () => {
    const factor = buildSslFactor({
      valid: false,
      issuer: "Unknown",
      reason: "timeout",
      error: "TLS handshake timed out"
    });

    expect(factor.impact).toBe(0);
    expect(factor.status).toBe("warn");
    expect(factor.reason).toBe("timeout");
  });

  it("does not score a header timeout as missing security controls", () => {
    const factor = buildHeadersFactor({
      reason: "timeout",
      present: [],
      missing: ["CSP", "HSTS", "XFO", "Referrer-Policy", "XCTO"],
      scoreDelta: -25,
      grade: "Poor"
    });

    expect(factor.impact).toBe(0);
    expect(factor.status).toBe("warn");
    expect(factor.missing).toEqual([]);
    expect(factor.reason).toBe("timeout");
  });
});
