import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../../../lib/validation/parse.ts";
import { unassignDevice } from "../../../../../../modules/rules/service.ts";

export const DELETE = route<{ ruleId: string; deviceId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  await unassignDevice(supabase, user.id, parse(uuid, params.ruleId), parse(uuid, params.deviceId));
  return ok(null, "Device unassigned");
});
