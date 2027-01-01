# ERD (Phase 1)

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
```

`private.audit_events` has no foreign keys on purpose.
