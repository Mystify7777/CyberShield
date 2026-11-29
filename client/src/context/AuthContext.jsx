import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import API from "../services/api";
import { refreshSession as coordinateRefresh } from "../services/refreshCoordinator";
import {
  clearCachedProfile,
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
    setUser((currentUser) => {
      if (!currentUser) return currentUser;

      const nextUser = typeof updates === "function"
        ? updates(currentUser)
        : { ...currentUser, ...updates };

      return writeCachedProfile(nextUser);
    });
  }, []);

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
    const unsubscribe = subscribeToSessionInvalidation(() => clearSession());

    refreshSession().finally(() => {
      if (mounted) setIsInitializing(false);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [clearSession, refreshSession]);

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
