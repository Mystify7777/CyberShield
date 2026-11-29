import axios from "axios";

let refreshPromise = null;

const refreshClient = axios.create({
  withCredentials: true
});

/**
 * All refresh-cookie rotations must pass through this coordinator.
 * The promise is shared across startup restoration and 401 recovery so a
 * single cookie can never be rotated by two concurrent browser requests.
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
