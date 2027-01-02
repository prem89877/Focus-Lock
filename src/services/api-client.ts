export type FieldErrors = Record<string, string>;

export class ApiError extends Error {
  override name = "ApiError";
  readonly code: string;
  readonly status: number;
  readonly fields: FieldErrors;

  constructor(code: string, message: string, status: number, fields: FieldErrors = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

type Envelope<T> =
  | { success: true; data: T; message: string }
  | { success: false; error: { code: string; message: string; fields?: { field: string; message: string }[] } };

type Options = { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown; timeoutMs?: number };

/** Same-origin only: the backend uses cookie sessions and rejects cross-origin writes. */
export async function apiRequest<T>(path: string, options: Options = {}): Promise<{ data: T; message: string }> {
  const { method = "GET", body, timeoutMs = 15_000 } = options;
  let response: Response;
  let payload: Envelope<T>;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    payload = (await response.json()) as Envelope<T>;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new ApiError("TIMEOUT", "The server took too long to respond. Try again.", 0);
    }
    throw new ApiError("NETWORK", "Could not reach the server. Check your connection and try again.", 0);
  }
  if (payload.success) return { data: payload.data, message: payload.message };
  const fields = Object.fromEntries((payload.error.fields ?? []).map((item) => [item.field, item.message]));
  throw new ApiError(payload.error.code, payload.error.message, response.status, fields);
}
