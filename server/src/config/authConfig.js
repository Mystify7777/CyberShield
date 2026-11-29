export const validateAuthConfig = (env = process.env) => {
  const isProduction = env.NODE_ENV === "production";
  const requiredSecrets = isProduction
    ? ["JWT_SECRET", "JWT_REFRESH_SECRET", "OTP_HASH_SECRET"]
    : [];

  const missing = requiredSecrets.filter((key) => !String(env[key] || "").trim());

  if (missing.length > 0) {
    const error = new Error(`Missing required authentication configuration: ${missing.join(", ")}`);
    error.code = "AUTH_CONFIG_MISSING";
    error.missing = missing;
    throw error;
  }

  return true;
};
