import { ok } from "../../../lib/api/response.ts";

export const dynamic = "force-dynamic";

/** Liveness only: no database call and no configuration or infrastructure details. */
export function GET() {
  return ok({ status: "ok" }, "Service is running");
}
