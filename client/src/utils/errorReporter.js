import axios from "axios";
import { getApiBaseUrl } from "./runtimeConfig";

const ERROR_CONTEXT_KEY = "cybershield_error_context";

export const saveErrorContext = (context) => {
  try {
    sessionStorage.setItem(ERROR_CONTEXT_KEY, JSON.stringify(context));
  } catch {
    // Ignore storage failures in private mode or restricted environments.
  }
};

export const getErrorContext = () => {
  try {
    const raw = sessionStorage.getItem(ERROR_CONTEXT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const clearErrorContext = () => {
  try {
    sessionStorage.removeItem(ERROR_CONTEXT_KEY);
  } catch {
    // No-op
  }
};

export const sendErrorReport = async () => {
  const context = getErrorContext();

  if (!context?.message) {
    throw new Error("No error context available");
  }

  await axios.post(`${getApiBaseUrl()}/system/client-errors`, {
    ...context,
    userAgent: navigator.userAgent
  });

  clearErrorContext();
};
