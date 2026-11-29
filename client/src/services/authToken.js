let accessToken = null;

const listeners = new Set();

export const getAccessToken = () => accessToken;

export const setAccessToken = (token) => {
  accessToken = typeof token === "string" && token.trim() ? token : null;
  return accessToken;
};

export const clearAccessToken = () => {
  accessToken = null;
};

export const hasAccessToken = () => Boolean(accessToken);

export const subscribeToSessionInvalidation = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const invalidateSession = (reason = "unauthorized") => {
  clearAccessToken();
  listeners.forEach((listener) => listener(reason));
};
