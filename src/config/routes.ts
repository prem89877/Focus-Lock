export const ROUTES = {
  login: "/login",
  signup: "/signup",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  dashboard: "/dashboard",
} as const;

export const isProtectedPath = (path: string) => path === ROUTES.dashboard || path.startsWith(`${ROUTES.dashboard}/`);

/** Where to send a signed-out visitor, keeping the page they wanted. Null means let them through. */
export function guardRedirect(path: string, search: string, signedIn: boolean): string | null {
  if (signedIn || !isProtectedPath(path)) return null;
  return `${ROUTES.login}?next=${encodeURIComponent(path + search)}`;
}
