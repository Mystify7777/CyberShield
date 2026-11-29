import axios from "axios";
import { saveErrorContext } from "../utils/errorReporter";
import { getApiBaseUrl } from "../utils/runtimeConfig";
import {
  getAccessToken,
  invalidateSession,
  setAccessToken
} from "./authToken";

const API = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true
});

let refreshPromise = null;

const refreshAccessToken = async () => {
  if (!refreshPromise) {
    refreshPromise = API.post("/auth/refresh", null, {
      _skipAuthRefresh: true
    })
      .then((response) => {
        setAccessToken(response.data.accessToken);
        return response.data.accessToken;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};

API.interceptors.request.use((req) => {
  const token = getAccessToken();

  if (token) {
    req.headers.Authorization = `Bearer ${token}`;
  } else if (req.headers?.Authorization) {
    delete req.headers.Authorization;
  }

  return req;
});

API.interceptors.response.use(
  (response) => {
    const payload = response.data;

    if (payload && typeof payload === "object" && "success" in payload) {
      response.data = payload.data;
    }

    return response;
  },
  async (error) => {
    const status = error?.response?.status;
    const requestUrl = error?.config?.url || "";
    const isReportingCall = requestUrl.includes("/system/client-errors");
    const isServerError = Number.isInteger(status) && status >= 500 && status <= 599;
    const isAuthRequest = requestUrl.includes("/auth/login")
      || requestUrl.includes("/auth/refresh")
      || requestUrl.includes("/auth/logout");
    const alreadyRetried = Boolean(error?.config?._authRetry);

    if (status === 401 && !isAuthRequest && !alreadyRetried) {
      try {
        const token = await refreshAccessToken();
        error.config._authRetry = true;
        error.config.headers = error.config.headers || {};
        error.config.headers.Authorization = `Bearer ${token}`;
        return API.request(error.config);
      } catch {
        invalidateSession("refresh-failed");
      }
    }

    saveErrorContext({
      source: "API",
      message: error?.response?.data?.message || error?.message || "API request failed",
      stack: error?.stack,
      path: window.location.pathname,
      method: error?.config?.method?.toUpperCase(),
      statusCode: status
    });

    if (
      !isReportingCall &&
      isServerError &&
      typeof window !== "undefined" &&
      window.location.pathname !== "/500"
    ) {
      window.location.assign("/500");
    }

    return Promise.reject(error);
  }
);

export default API;
