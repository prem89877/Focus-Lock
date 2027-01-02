import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { readRawBody } from "../../../../lib/validation/parse.ts";
import { billingConfig, webhookSecret } from "../../../../modules/payments/config.ts";
import { processWebhook } from "../../../../modules/payments/service.ts";

// Authenticated by the signature over the raw body, not by cookies.
export const POST = deviceRoute(async (request) => {
  rateLimit(`razorpay-webhook:${clientIp(request)}`, 300, 60_000);
  const result = await processWebhook(
    createAdminClient,
    { secret: webhookSecret(), periodDays: () => billingConfig().periodDays },
    {
      rawBody: await readRawBody(request, 128 * 1024),
      signature: request.headers.get("x-razorpay-signature"),
      eventId: request.headers.get("x-razorpay-event-id"),
    },
  );
  return ok(result, "Event received");
});
