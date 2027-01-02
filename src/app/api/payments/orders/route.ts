import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { billingConfig, razorpayKeys } from "../../../../modules/payments/config.ts";
import { createRazorpay } from "../../../../modules/payments/razorpay.ts";
import { createOrder, createOrderSchema } from "../../../../modules/payments/service.ts";

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`payment-order:${user.id}`, 10, 10 * 60_000);
  const input = await parseBody(request, createOrderSchema);
  const deps = { db: supabase, admin: createAdminClient, razorpay: createRazorpay(razorpayKeys()), billing: billingConfig() };
  return ok(await createOrder(deps, user.id, input), "Order ready", 201);
});
