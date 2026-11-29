import { Navigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export default function PrivateRoute({ children, adminOnly = false }) {
  const { user, isAuthenticated, isInitializing } = useAuth();

  if (isInitializing) {
    return <div className="p-4 text-sm text-gray-500">Restoring session...</div>;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (adminOnly && !["ADMIN", "SUPER_ADMIN"].includes(user?.role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}
