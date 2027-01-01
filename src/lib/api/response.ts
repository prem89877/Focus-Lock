import { AppError } from "../errors/app-error.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export function ok<T>(data: T, message = "Operation completed successfully", status = 200): Response {
  return Response.json({ success: true, data, message }, { status, headers: NO_STORE });
}

/** Turns any thrown value into a safe response. Unknown errors reveal nothing. */
export function fail(error: unknown): Response {
  const known = error instanceof AppError;
  if (!known) {
    // Only the error class is logged: messages may contain tokens or personal data.
    console.error("Unhandled error:", error instanceof Error ? error.name : typeof error);
  }
  const safe = known ? error : new AppError("INTERNAL_ERROR", "Something went wrong");
  return Response.json(
    {
      success: false,
      error: { code: safe.code, message: safe.message, ...(safe.fields && { fields: safe.fields }) },
    },
    { status: safe.status, headers: NO_STORE },
  );
}
