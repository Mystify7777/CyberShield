import axios from "axios";
import { getApiBaseUrl } from "../utils/runtimeConfig.js";

const REFRESH_LOCK_NAME = "cybershield-auth-refresh";
const REFRESH_CHANNEL_NAME = "cybershield-auth";
let refreshPromise = null;
const sessionListeners = new Set();

let refreshChannel = null;

const getRefreshChannel = () => {
  if (!refreshChannel && typeof BroadcastChannel !== "undefined") {
    refreshChannel = new BroadcastChannel(REFRESH_CHANNEL_NAME);
    refreshChannel.addEventListener("message", (event) => {
      if (event.data?.type !== "session-refreshed" || !event.data.session) {
        return;
      }

      sessionListeners.forEach((listener) => listener(event.data.session));
    });
  }

  return refreshChannel;
};

export const closeRefreshChannel = () => {
  refreshChannel?.close();
  refreshChannel = null;
};

export const refreshClient = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true
});

const performRefresh = async () => {
  const { data } = await refreshClient.post("/auth/refresh", null);
  const session = data.data;

  getRefreshChannel()?.postMessage({
    type: "session-refreshed",
    session
  });

  return session;
};

const withRefreshLock = async (operation) => {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(
      REFRESH_LOCK_NAME,
      { mode: "exclusive" },
      operation
    );
  }

  // Older browsers do not expose Web Locks. Keep the existing same-tab
  // single-flight behavior rather than introducing an unsafe localStorage lock.
  return operation();
};

export const subscribeToRemoteSession = (listener) => {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
};

/**
 * All refresh-cookie rotations pass through one same-tab promise and,
 * when supported, one browser-wide Web Lock. The BroadcastChannel keeps
 * access-token/session state synchronized across tabs after a successful
 * rotation.
 */
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = withRefreshLock(performRefresh)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};
