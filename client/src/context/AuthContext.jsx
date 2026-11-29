import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import API from "../services/api";
import {
  refreshSession as coordinateRefresh,
  subscribeToRemoteSession
} from "../services/refreshCoordinator";
import {
  clearCachedProfile,
  persistCachedProfile,
  readCachedProfile,
  subscribeToProfile,
  writeCachedProfile
} from "../services/profileStore";
import {
  clearAccessToken,
  setAccessToken,
  subscribeToSessionInvalidation
} from "../services/authToken";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readCachedProfile);
  const [isInitializing, setIsInitializing] = useState(true);

  const updateUser = useCallback((updates) => {
    if (!user) return;

    const nextUser = typeof updates === "function"
      ? updates(user)
      : { ...user, ...updates };

    const safeUser = persistCachedProfile(nextUser);
    setUser(safeUser);
  }, [user]);

  useEffect(() => subscribeToProfile((profile) => {
    setUser(profile);
  }), []);

  const clearSession = useCallback(() => {
    clearAccessToken();
    clearCachedProfile();
    setUser(null);
  }, []);

  const applySession = useCallback((session) => {
    const nextUser = session?.user || null;

    if (session?.accessToken) {
      setAccessToken(session.accessToken);
    } else {
      clearAccessToken();
    }

    if (nextUser) {
      setUser(writeCachedProfile(nextUser));
    } else {
      clearSession();
    }

    return nextUser;
  }, [clearSession]);

  const refreshSession = useCallback(async () => {
    try {
      const data = await coordinateRefresh();
      applySession(data);
      return data.user;
    } catch {
      clearSession();
      return null;
    }
  }, [applySession, clearSession]);

  useEffect(() => {
    let mounted = true;
    const unsubscribeInvalidation = subscribeToSessionInvalidation(() => clearSession());
    const unsubscribeRemoteSession = subscribeToRemoteSession((session) => {
      if (mounted) {
        applySession(session);
      }
    });

    refreshSession().finally(() => {
      if (mounted) setIsInitializing(false);
    });

    return () => {
      mounted = false;
      unsubscribeInvalidation();
      unsubscribeRemoteSession();
    };
  }, [applySession, clearSession, refreshSession]);

  const login = useCallback(async (credentials) => {
    const { data } = await API.post("/auth/login", credentials, {
      _skipAuthRefresh: true
    });
    applySession(data);
    return data.user;
  }, [applySession]);

  const logout = useCallback(async (redirectPath = "/login") => {
    try {
      await API.post("/auth/logout", null, { _skipAuthRefresh: true });
    } catch {
      // Local session state must still be cleared if the server is unavailable.
    } finally {
      clearSession();
      window.location.assign(redirectPath);
    }
  }, [clearSession]);

  const value = useMemo(() => ({
    user,
    isAuthenticated: Boolean(user && !isInitializing),
    isInitializing,
    login,
    logout,
    refreshSession,
    updateUser
  }), [user, isInitializing, login, logout, refreshSession, updateUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  return context;
};
