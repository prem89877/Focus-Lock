const BASE = "http://redirect.invalid";

/** Returns a same-origin path, or the fallback for anything that could leave the site. */
export function safeRedirectPath(target: unknown, fallback = "/"): string {
  if (typeof target !== "string" || !target.startsWith("/")) return fallback;
  // Browsers treat backslashes as slashes and strip control characters.
  if (/[\\\u0000-\u001f\u007f]/.test(target)) return fallback;

  let url: URL;
  try {
    url = new URL(target, BASE);
  } catch {
    return fallback;
  }
  // Dot segments can normalise to a protocol-relative "//host" path.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
