export const validateAuthConfig = (env = process.env) => {
  const missing = ["JWT_SECRET", "JWT_REFRESH_SECRET", "OTP_HASH_SECRET"]
    .filter((key) => !String(env[key] || "").trim());

  if (missing.length > 0) {
    const error = new Error(`Missing required authentication configuration: ${missing.join(", ")}`);
    error.code = "AUTH_CONFIG_MISSING";
    error.missing = missing;
    throw error;
  }

  return true;
};
