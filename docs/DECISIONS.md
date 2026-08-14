# Implemented decisions

Only durable implemented decisions belong here. Proposals and unresolved choices remain in `TASKS.md`.

## DEC-001 — Connection identity is immutable and database-enforced

- Date: 2026-08-14
- Context: Application joins rejected cross-user and cross-provider connection chains, but ordinary normalized foreign keys could not express those transitive equalities. Cascading a provider-connection owner update would silently transfer linked accounts.
- Decision: Store exact `user_id` and `provider_id` shadows on `institution_connection`; enforce provider, owner, and account relationships with composite foreign keys using delete cascades and update restriction. Retain an insert/immutability trigger to validate or derive the shadows and keep the old Worker compatible while migrations run before deployment.
- Consequences: Every maintained connection writer dual-writes identity; direct identity reassignment is rejected; manual accounts remain nullable; public DTOs must exclude the user shadow. Rollout needs a zero-row preflight and maintenance-window review because Drizzle builds the supporting indexes transactionally.
- Evidence: Authored schemas, `20260814200242_sec_017_connection_invariants`, `test/db/connection-invariants.test.ts`, and `docs/CONNECTION_INVARIANTS.md`.
- Superseded decision: None.
