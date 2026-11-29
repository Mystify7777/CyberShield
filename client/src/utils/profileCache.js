const USER_STORAGE_KEY = "user";
const PROFILE_UPDATE_EVENT = "cybershield:profile-update";

export const updateCachedUserProfile = (updates) => {
  if (!updates || typeof updates !== "object") return;

  try {
    const current = JSON.parse(localStorage.getItem(USER_STORAGE_KEY) || "null");
    if (!current || typeof current !== "object") return;

    const { token: _token, accessToken: _accessToken, ...safeCurrent } = current;
    const next = { ...safeCurrent, ...updates };
    delete next.token;
    delete next.accessToken;

    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(PROFILE_UPDATE_EVENT, { detail: next }));
  } catch {
    // The cache is non-authoritative. Ignore malformed/unavailable local data.
  }
};
