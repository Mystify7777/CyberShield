import axios from "axios";
import { getApiBaseUrl } from "../utils/runtimeConfig.js";

let refreshPromise = null;

export const refreshClient = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true
});

/**
 * All refresh-cookie rotations must pass through this coordinator.
 * Startup restoration and 401 recovery receive the same in-flight promise.
 */
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = refreshClient.post("/auth/refresh", null)
      .then(({ data }) => data.data)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};
