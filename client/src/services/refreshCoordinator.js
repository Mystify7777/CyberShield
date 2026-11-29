import API from "./api";

let refreshPromise = null;

/**
 * All refresh-cookie rotations must pass through this coordinator.
 * The promise is shared across startup restoration and 401 recovery so a
 * single cookie can never be rotated by two concurrent browser requests.
 */
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = API.post("/auth/refresh", null, {
      _skipAuthRefresh: true
    })
      .then(({ data }) => data)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};
