import { apiRequest } from "./api-client.ts";

const post = (path: string, body?: unknown) => apiRequest<null>(`/api/auth/${path}`, { method: "POST", body });

export const login = (body: { email: string; password: string }) =>
  apiRequest<{ userId: string }>("/api/auth/login", { method: "POST", body });
export const register = (body: { email: string; password: string; confirmPassword: string }) => post("register", body);
export const requestPasswordReset = (body: { email: string }) => post("password-reset", body);
export const updatePassword = (body: { password: string; confirmPassword: string }) => post("password", body);
export const logout = () => post("logout");

export const googleSignInUrl = (next: string) => `/api/auth/google?next=${encodeURIComponent(next)}`;
