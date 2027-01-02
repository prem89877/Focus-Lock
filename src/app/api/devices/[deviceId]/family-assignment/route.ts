import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../../lib/validation/parse.ts";
import { assignFamilySchema, assignToFamily, removeFamilyAssignment } from "../../../../../modules/devices/service.ts";

type Params = { deviceId: string };

export const POST = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`device-assign:${user.id}`, 30, 60 * 60_000);
  const deviceId = parse(uuid, params.deviceId);
  const { familyId } = await parseBody(request, assignFamilySchema);
  return ok(await assignToFamily(supabase, user.id, deviceId, familyId), "Family assignment requested");
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  await removeFamilyAssignment(supabase, user.id, parse(uuid, params.deviceId));
  return ok(null, "Family assignment removed");
});
