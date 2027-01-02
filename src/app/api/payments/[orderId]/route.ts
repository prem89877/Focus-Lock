import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { getPayment } from "../../../../modules/payments/service.ts";

export const GET = route<{ orderId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  return ok(await getPayment(supabase, user.id, params.orderId));
});
