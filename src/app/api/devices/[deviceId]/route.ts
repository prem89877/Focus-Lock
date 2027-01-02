import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../lib/validation/parse.ts";
import { getDevice, renameDevice, revokeDevice, updateDeviceSchema } from "../../../../modules/devices/service.ts";

type Params = { deviceId: string };

export const GET = route<Params>(async (_request, params) => {
  const { supabase } = await requireUser();
  return ok(await getDevice(supabase, parse(uuid, params.deviceId)));
});

export const PATCH = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  const deviceId = parse(uuid, params.deviceId);
  const { name } = await parseBody(request, updateDeviceSchema);
  return ok(await renameDevice(supabase, user.id, deviceId, name), "Device updated");
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`device-revoke:${user.id}`, 30, 60 * 60_000);
  await revokeDevice(supabase, user.id, parse(uuid, params.deviceId));
  return ok(null, "Device revoked");
});
