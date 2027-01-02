import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../../../lib/validation/parse.ts";
import { decideFamilyRequest, decideRequestSchema } from "../../../../../../modules/devices/service.ts";

export const POST = route<{ deviceId: string }>(async (request, params) => {
  const { supabase, user } = await requireUser();
  const deviceId = parse(uuid, params.deviceId);
  const { approve } = await parseBody(request, decideRequestSchema);
  await decideFamilyRequest(supabase, user.id, deviceId, approve);
  return ok(null, approve ? "Device approved" : "Device rejected");
});
