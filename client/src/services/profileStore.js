const USER_STORAGE_KEY = "user";
const profileListeners = new Set();

const withoutCredentials = (user) => {
  if (!user || typeof user !== "object") return null;
  const { token: _token, accessToken: _accessToken, ...safeUser } = user;
  return safeUser;
};

export const readCachedProfile = () => {
  try {
    return withoutCredentials(JSON.parse(localStorage.getItem(USER_STORAGE_KEY) || "null"));
  } catch {
    return null;
  }
};

export const persistCachedProfile = (user) => {
  const safeUser = withoutCredentials(user);

  if (!safeUser) {
    localStorage.removeItem(USER_STORAGE_KEY);
    return null;
  }

  localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(safeUser));
  return safeUser;
};

export const writeCachedProfile = (user) => {
  const safeUser = persistCachedProfile(user);
  profileListeners.forEach((listener) => listener(safeUser));
  return safeUser;
};

export const updateCachedProfile = (updates) => {
  const current = readCachedProfile();
  if (!current) return null;

  const next = typeof updates === "function"
    ? updates(current)
    : { ...current, ...updates };

  return writeCachedProfile(next);
};

export const clearCachedProfile = () => writeCachedProfile(null);

export const subscribeToProfile = (listener) => {
  profileListeners.add(listener);
  return () => profileListeners.delete(listener);
};
