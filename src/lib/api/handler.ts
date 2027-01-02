import { AppError } from "../errors/app-error.ts";
import { fail } from "./response.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated writes, in addition to SameSite cookies. Native clients
 * send no Origin header and are unaffected.
 */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method)) return;
  const origin = request.headers.get("origin");
  if (!origin) return;
  const expected = request.headers.get("host") ?? new URL(request.url).host;
  let host = "";
  try {
    host = new URL(origin).host;
  } catch {
    // "null" and malformed origins are rejected below.
  }
  if (host !== expected) throw new AppError("AUTHORIZATION_ERROR", "Cross-origin request rejected");
}

/** Wraps a route handler with the origin check and the shared error response. */
export function route<P extends object = object>(handler: (request: Request, params: P) => Promise<Response>) {
  return async (request: Request, context: { params: Promise<P> }): Promise<Response> => {
    try {
      assertSameOrigin(request);
      return await handler(request, await context.params);
    } catch (error) {
      return fail(error);
    }
  };
}
