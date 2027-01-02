# Backend Phase 4: partners, unlocks, subscriptions, Razorpay

No SQL or migration changed. Eligibility, timing, limits, state transitions, audit, quotas and policy
jobs are enforced by migrations 0019-0026; the API calls those functions. Response shape and error
format are those of `BACKEND.md`; 503 `SERVICE_UNAVAILABLE` is new (payments not configured or
provider unreachable).

## Compatibility with Phases 1-3
- Same route wrapper, Zod validation, RLS client, and admin client for service_role functions only.
- Unlock changes queue jobs in `private.policy_generation_jobs` by database trigger. The existing
  worker and compiler copy `unlocks[]`; device delivery and reports are unchanged.
- Quotas come from `get_quota_status` and the 0026 triggers. There is no second calculation.

## Endpoints (all need a signed-in user unless noted)
| Method and path | Access | Input |
|---|---|---|
| GET `/api/accountability/partners` | own | `role?`, `status?` |
| POST `/api/accountability/invitations` | user | `{email}`; returns `token` once |
| POST `/api/accountability/invitations/:token/accept` | invited verified email | |
| DELETE `/api/accountability/partners/:partnershipId` | either side | also withdraws an invitation |
| GET, PUT `/api/blocking-rules/:ruleId/unlock-policy` | viewer, manager | `{mode, lockMinutes?, windowMinutes?}` |
| GET, POST `/api/unlock-requests` | own | `{ruleId, deviceId, type?, reasonCode?, partnershipId?}` |
| GET `/api/unlock-requests/:requestId` | requester | adds `enforcement`, `history` |
| POST `.../complete` | requester | after the 30 minute cooldown |
| POST `.../cancel` | requester | pending or cooling down |
| POST `.../revoke` | requester, partner, family owner/admin | `{reasonCode?}` |
| GET `/api/unlock-approvals` | approvers | |
| POST `/api/unlock-approvals/:requestId/decision` | partner or family owner/admin | `{approve, reasonCode?}` |
| GET `/api/subscription-plans` | user | |
| GET `/api/subscription` | own, personal scope | |
| GET `/api/families/:familyId/subscription` | owner, admin | |
| POST `/api/subscriptions/:subscriptionId/cancel` | payer user or family owner | |
| POST `/api/payments/orders` | user; family owner | `{planCode, familyId?, idempotencyKey}` |
| POST `/api/payments/verify` | payer | `{orderId, paymentId, signature}` |
| GET `/api/payments/:orderId` | payer | |
| POST `/api/webhooks/razorpay` | Razorpay signature | raw event |
| GET, POST `/api/internal/maintenance` | `Bearer CRON_SECRET` | |

## Unlock states and rules
`pending`, `cooling_down`, `approved` -> `rejected`, `cancelled`, `expired`, `revoked` (full table
in `UNLOCK_AND_ACTIVITY.md`). Server time only.
- Cooldown: 30 minutes, then `complete`. One open request per rule and device.
- Emergency: 15 minutes, once per UTC day. A family `member` on a family rule needs owner/admin
  approval; the approver's role is checked at decision time.
- `enforcement.stage`: `not_activated`, `awaiting_policy`, `policy_generated`, `policy_delivered`,
  `applied`, `device_failed`, and after the end `awaiting_restoration`, `restoration_generated`,
  `restoration_delivered`, `restoration_applied`. `applied` stages come from device reports only.
- Run `/api/internal/maintenance` and `/api/internal/policy-worker` every minute. Without them
  expiry is not recorded and no policy is built.

## Payment flow
1. `orders`: price, currency and owner are set by the server; a repeated `idempotencyKey` returns the
   same order. Open Razorpay Checkout with `orderId` and `keyId`.
2. `verify`: checks the checkout signature, then the payment at Razorpay (order, amount, currency,
   `captured`). `authorized` stays `pending`.
3. Webhook: signature over the raw body, then `process_payment_webhook`. Duplicates and older states
   are ignored. Unknown order: 503 so that Razorpay retries. Amount mismatch: stored as `failed`.

Renewal is a new order (no Razorpay recurring mandate, no automatic charge). A paid renewal extends
the running period. Downgrade: cancel, or let the period end. There is no proration.

## Configuration (manual)
`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_CURRENCY`,
`SUBSCRIPTION_PERIOD_DAYS`, `PLAN_PRICE_PREMIUM_INDIVIDUAL_MINOR`, `PLAN_PRICE_FAMILY_MINOR`,
plus `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET`.

In Razorpay: enable automatic capture; add a webhook to `<APP_URL>/api/webhooks/razorpay` with the
same secret and events `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`.

## Errors
400 invalid input or signature; 403 not allowed; 404 not found or hidden; 409 open request, daily
limit, lock, cooldown not finished, wrong state; 429 rate limit (in memory, per instance); 503 above.

## Not supported by the current schema
- Declining a partner invitation (it expires; the sender can withdraw it).
- Listing received invitations before acceptance (the recipient has only the token).
- Automatic completion of a cooldown: the requester calls `complete`.
- A database rule against duplicate pending invitations (the app check can race).
- Two renewal orders paid at the same moment can overlap instead of adding up.

## Known security limit (open decision)
A rule manager can still disable, delete or edit a rule, or change a non-timed unlock mode, which
bypasses cooldown or partner approval. For personal rules that manager is the user. Closing this
needs database enforcement (a forward migration), because clients can call Supabase directly.

## Testing
`npm test` covers the application layer with an in-memory database and mocked Razorpay. No real
payment is made. Database behaviour: `supabase/tests/004` and `005` on a disposable Postgres.
