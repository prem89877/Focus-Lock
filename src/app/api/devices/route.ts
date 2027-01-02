import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { rateLimit } from "../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseBody, parseQuery } from "../../../lib/validation/parse.ts";
import {
  listDevices,
  listDevicesSchema,
  registerDevice,
  registerDeviceSchema,
} from "../../../modules/devices/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  return ok(await listDevices(supabase, user.id, parseQuery(request, listDevicesSchema)));
});

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`device-register:${user.id}`, 20, 60 * 60_000);
  const input = await parseBody(request, registerDeviceSchema);
  return ok(await registerDevice(supabase, input), "Device registered", 201);
});
