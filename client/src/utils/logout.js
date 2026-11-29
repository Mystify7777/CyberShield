import { clearAccessToken } from "../services/authToken";

export const performLogout = async (navigate, redirectPath = "/login") => {
  try {
    const { default: API } = await import("../services/api");
    await API.post("/auth/logout", null, { _skipAuthRefresh: true });
  } catch {
    // Local session state is still cleared if the server is unavailable.
  } finally {
    clearAccessToken();
    localStorage.removeItem("user");
    navigate(redirectPath);
  }
};
