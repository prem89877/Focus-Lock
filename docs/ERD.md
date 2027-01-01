# ERD (Phases 1-5)

```mermaid
erDiagram
  AUTH_USERS ||--o| PROFILES : "has"
  PROFILES ||--o{ FAMILY_MEMBERSHIPS : "holds"
  FAMILIES ||--o{ FAMILY_MEMBERSHIPS : "has"
  FAMILIES ||--o{ FAMILY_INVITATIONS : "issues"
  PROFILES ||--o{ DEVICES : "uses"
  PLATFORMS ||--o{ DEVICES : "runs"
  FAMILIES |o--o{ DEVICES : "manages"
  DEVICES ||--o{ DEVICE_CREDENTIALS : "authenticates with"
  BLOCKING_CATEGORIES ||--o{ CATEGORY_ENTRIES : "contains"
  PLATFORMS |o--o{ CATEGORY_ENTRIES : "identifies app on"
  PROFILES |o--o{ BLOCKING_RULES : "owns (XOR family)"
  FAMILIES |o--o{ BLOCKING_RULES : "owns (XOR user)"
  BLOCKING_RULES ||--o{ RULE_TARGETS : "blocks"
  BLOCKING_CATEGORIES |o--o{ RULE_TARGETS : "referenced by"
  PLATFORMS |o--o{ RULE_TARGETS : "identifies app on"
  DEVICES |o--o{ RULE_TARGETS : "holds iOS selection"
  BLOCKING_RULES ||--o{ RULE_DEVICE_ASSIGNMENTS : "assigned through"
  DEVICES ||--o{ RULE_DEVICE_ASSIGNMENTS : "receives"
  BLOCKING_RULES ||--o{ RULE_SCHEDULES : "active during"
  DEVICES ||--o{ ENFORCEMENT_POLICIES : "has versions"
  DEVICES ||--o| DEVICE_SYNC_STATES : "reports through"
  ENFORCEMENT_POLICIES |o--o{ DEVICE_SYNC_STATES : "target and applied"
  DEVICES ||--o{ POLICY_GENERATION_JOBS : "queued builds"
  ENFORCEMENT_POLICIES |o--o{ POLICY_GENERATION_JOBS : "result"
  PROFILES ||--o{ ACCOUNTABILITY_PARTNERS : "is protected by"
  PROFILES |o--o{ ACCOUNTABILITY_PARTNERS : "acts as partner"
  PROFILES ||--o{ UNLOCK_REQUESTS : "requests"
  UNLOCK_REQUESTS ||--o{ UNLOCK_DECISIONS : "history"
  PROFILES ||--o{ ACTIVITY_LOGS : "owns"
  PROFILES ||--o{ DAILY_USAGE_STATS : "owns"
  SUBSCRIPTION_PLANS ||--o{ SUBSCRIPTIONS : "defines"
  PROFILES |o--o{ SUBSCRIPTIONS : "owns (XOR family)"
  FAMILIES |o--o{ SUBSCRIPTIONS : "owns (XOR user)"
  SUBSCRIPTIONS ||--o{ PAYMENT_RECORDS : "paid by"
  PROFILES |o--o{ PAYMENT_RECORDS : "payer"
```

`private.audit_events` and `private.webhook_events` have no foreign keys on purpose.
A subscription keeps no owner only after the owner account is deleted (`anonymized_at`).
`policy_generation_jobs` is in `private`. Policy `scope_id` has no foreign key, so rows stay immutable.

Phase 4 history and activity tables keep `rule_id`, `device_id`, `family_id` and `partnership_id`
without foreign keys, so deleting those rows does not rewrite history.
