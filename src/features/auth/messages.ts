const CALLBACK: Record<string, string> = {
  access_denied: "Sign-in was cancelled or the link has expired. Try again.",
  oauth_failed: "Google sign-in did not finish. Try again.",
  invalid_callback: "That sign-in link is not valid. Request a new one.",
  exchange_failed: "That link has expired or was opened in another browser. Request a new one.",
};

/** Only known codes are shown, so the query string can never inject text. */
export const callbackMessage = (code: unknown): string | null =>
  typeof code === "string" && Object.hasOwn(CALLBACK, code) ? (CALLBACK[code] ?? null) : null;
