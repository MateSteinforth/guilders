# Implemented decisions

Only durable implemented decisions belong here. Proposals and unresolved choices remain in `TASKS.md`.

## DEC-001 — Connection identity is immutable and database-enforced

- Date: 2026-08-14
- Context: Application joins rejected cross-user and cross-provider connection chains, but ordinary normalized foreign keys could not express those transitive equalities. Cascading a provider-connection owner update would silently transfer linked accounts.
- Decision: Store exact `user_id` and `provider_id` shadows on `institution_connection`; enforce provider, owner, and account relationships with composite foreign keys using delete cascades and update restriction. Retain an insert/immutability trigger to validate or derive the shadows and keep the old Worker compatible while migrations run before deployment.
- Consequences: Every maintained connection writer dual-writes identity; direct identity reassignment is rejected; manual accounts remain nullable; public DTOs must exclude the user shadow. Rollout needs a zero-row preflight and maintenance-window review because Drizzle builds the supporting indexes transactionally.
- Evidence: Authored schemas, `20260814200242_sec_017_connection_invariants`, `test/db/connection-invariants.test.ts`, and `docs/CONNECTION_INVARIANTS.md`.
- Superseded decision: None.

## DEC-002 — Feature-route rate limits use the verified user principal

- Date: 2026-08-14
- Context: Session/bearer requests could evade the user quota by adding rotating `x-api-key` values, and separately keyed API keys would let one user multiply capacity.
- Decision: Resolve a session/bearer credential before an API key, verify API keys through Better Auth, and apply the Cloudflare feature-route limit exactly once as `user:<verified user ID>`. Disable Better Auth’s separate per-key request quota. Reject API-key contexts from provider authorization flows that require a persisted browser session.
- Consequences: All accepted credentials for one user share capacity; invalid raw credentials allocate no Cloudflare bucket; mixed valid credentials use the documented session/bearer precedence; API keys work for ordinary feature routes but not session-bound provider authorization.
- Evidence: Auth and rate-limit middleware, Better Auth configuration, connection-route guards, and `test/routes/rate-limit.test.ts`.
- Superseded decision: The raw `apikey:<header hash>` bucket introduced by the initial rate-limit implementation.
