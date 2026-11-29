import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import API from "../services/api";
import { clearAccessToken, setAccessToken } from "../services/authToken";

const AuthContext = createContext(null);

const USER_STORAGE_KEY = "user";

const readCachedUser = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(USER_STORAGE_KEY) || "null");
    if (!parsed || typeof parsed !== "object") return null;

    const { token: _token, ...safeUser } = parsed;
    return safeUser;
  } catch {
    return null;
  }
};

const persistSafeUser = (user) => {
  if (!user || typeof user !== "object") {
    localStorage.removeItem(USER_STORAGE_KEY);
    return;
  }

  const { token: _token, accessToken: _accessToken, ...safeUser } = user;
  localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(safeUser));
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readCachedUser);
  const [isInitializing, setIsInitializing] = useState(true);

  const applySession = useCallback((session) => {
    const nextUser = session?.user || null;

    if (session?.accessToken) {
      setAccessToken(session.accessToken);
    } else {
      clearAccessToken();
    }

    if (nextUser) {
      persistSafeUser(nextUser);
      setUser(nextUser);
    } else {
      localStorage.removeItem(USER_STORAGE_KEY);
      setUser(null);
    }

    return nextUser;
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const { data } = await API.post("/auth/refresh", null, {
        _skipAuthRefresh: true
      });
      applySession(data);
      return data.user;
    } catch {
      clearAccessToken();
      localStorage.removeItem(USER_STORAGE_KEY);
      setUser(null);
      return null;
    }
  }, [applySession]);

  useEffect(() => {
    let mounted = true;

    refreshSession().finally(() => {
      if (mounted) setIsInitializing(false);
    });

    return () => {
      mounted = false;
    };
  }, [refreshSession]);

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
      // Local credential state must still be cleared if the server is unavailable.
    } finally {
      clearAccessToken();
      localStorage.removeItem(USER_STORAGE_KEY);
      setUser(null);
      window.location.assign(redirectPath);
    }
  }, []);

  const value = useMemo(() => ({
    user,
    isAuthenticated: Boolean(user && !isInitializing),
    isInitializing,
    login,
    logout,
    refreshSession
  }), [user, isInitializing, login, logout, refreshSession]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  return context;
};
