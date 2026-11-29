import axios from "axios";

let refreshPromise = null;

export const refreshClient = axios.create({
  withCredentials: true
});

/**
 * All refresh-cookie rotations must pass through this coordinator.
 * Startup restoration and 401 recovery receive the same in-flight promise.
 */
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = refreshClient.post("/auth/refresh", null)
      .then(({ data }) => data)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};
