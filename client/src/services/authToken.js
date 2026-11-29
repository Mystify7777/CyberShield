let accessToken = null;

export const getAccessToken = () => accessToken;

export const setAccessToken = (token) => {
  accessToken = typeof token === "string" && token.trim() ? token : null;
  return accessToken;
};

export const clearAccessToken = () => {
  accessToken = null;
};

export const hasAccessToken = () => Boolean(accessToken);
