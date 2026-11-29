/**
 * Kept as a compatibility shim for older imports.
 * Authenticated components should call useAuth().logout() directly so context
 * state, the in-memory token, cached profile, and refresh cookie are cleared
 * by one owner.
 */
export const performLogout = (navigate, redirectPath = "/login", logout) => {
  if (typeof logout === "function") {
    return logout(redirectPath);
  }

  // There must be no local-only logout path.
  navigate("/login", { replace: true });
};
