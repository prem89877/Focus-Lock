# ERD (Phases 1-2)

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
```

`private.audit_events` has no foreign keys on purpose.
