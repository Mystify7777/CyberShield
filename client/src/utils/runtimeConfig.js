const normalizeBase = (value) => String(value || "").trim().replace(/\/+$/, "");

export const resolveApiBaseUrl = (rawBase, { isProduction, isDevelopment }) => {
  const normalized = normalizeBase(rawBase);

  if (!normalized) {
    if (isProduction) {
      throw new Error("VITE_API_URL is required in production");
    }

    if (isDevelopment) {
      return "http://localhost:5000/api";
    }

    throw new Error("VITE_API_URL is required");
  }

  return normalized.endsWith("/api") ? normalized : `${normalized}/api`;
};

export const getApiBaseUrl = () => {
  // Vite provides import.meta.env in the browser/build. Node's test runner does not.
  // Treat the absence of the Vite env object as a development/test environment so
  // modules that need the API base can still be loaded by node --test.
  const viteEnv = import.meta.env ?? {};
  return resolveApiBaseUrl(viteEnv.VITE_API_URL, {
    isProduction: Boolean(viteEnv.PROD),
    isDevelopment: viteEnv.DEV !== false && !viteEnv.PROD
  });
};
