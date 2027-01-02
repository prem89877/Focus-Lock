import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { createAdminClient } from "../../../../../lib/supabase/admin.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { issueCredential, revokeCredentials } from "../../../../../modules/devices/service.ts";

type Params = { deviceId: string };

/** Issue or rotate. The secret appears only in this response. */
export const POST = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`credential:${user.id}`, 10, 60 * 60_000);
  const deviceId = parse(uuid, params.deviceId);
  return ok(await issueCredential(supabase, createAdminClient, user.id, deviceId), "Credential issued", 201);
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`credential:${user.id}`, 10, 60 * 60_000);
  const deviceId = parse(uuid, params.deviceId);
  return ok(await revokeCredentials(supabase, createAdminClient, user.id, deviceId), "Credentials revoked");
});
