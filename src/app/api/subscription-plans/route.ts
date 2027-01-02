import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { billingConfig } from "../../../modules/payments/config.ts";
import { listPlans } from "../../../modules/subscriptions/service.ts";

export const GET = route(async () => {
  const { supabase } = await requireUser();
  let billing = null;
  try {
    billing = billingConfig();
  } catch {
    // Plans stay readable when selling is not configured.
  }
  return ok(await listPlans(supabase, billing));
});
