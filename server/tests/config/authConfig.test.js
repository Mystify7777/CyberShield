import { describe, expect, it } from "vitest";
import { validateAuthConfig } from "../../src/config/authConfig.js";

describe("validateAuthConfig", () => {
  it("allows development startup without production auth secrets", () => {
    expect(validateAuthConfig({
      NODE_ENV: "development"
    })).toBe(true);
  });

  it("allows test startup without production auth secrets", () => {
    expect(validateAuthConfig({
      NODE_ENV: "test"
    })).toBe(true);
  });

  it("requires every auth secret in production", () => {
    expect(() => validateAuthConfig({
      NODE_ENV: "production",
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret"
    })).toThrow("OTP_HASH_SECRET");

    expect(() => validateAuthConfig({
      NODE_ENV: "production",
      JWT_REFRESH_SECRET: "refresh-secret",
      OTP_HASH_SECRET: "otp-secret"
    })).toThrow("JWT_SECRET");
  });

  it("accepts a complete production auth configuration", () => {
    expect(validateAuthConfig({
      NODE_ENV: "production",
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret",
      OTP_HASH_SECRET: "otp-secret"
    })).toBe(true);
  });

  it("rejects blank production secrets", () => {
    expect(() => validateAuthConfig({
      NODE_ENV: "production",
      JWT_SECRET: "access-secret",
      JWT_REFRESH_SECRET: "refresh-secret",
      OTP_HASH_SECRET: "   "
    })).toThrow("OTP_HASH_SECRET");
  });
});
