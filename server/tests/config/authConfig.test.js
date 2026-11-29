import { describe, expect, it } from "vitest";
import { validateAuthConfig } from "../../src/config/authConfig.js";

describe("validateAuthConfig", () => {
  it("accepts configured auth secrets", () => {
    expect(validateAuthConfig({
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret",
      OTP_HASH_SECRET: "otp-secret"
    })).toBe(true);
  });

  it("fails before startup when OTP_HASH_SECRET is missing", () => {
    expect(() => validateAuthConfig({
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret"
    })).toThrow("OTP_HASH_SECRET");
  });

  it("rejects blank auth secrets", () => {
    expect(() => validateAuthConfig({
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret",
      OTP_HASH_SECRET: "   "
    })).toThrow("OTP_HASH_SECRET");
  });
});
