# Guilders Architecture

This describes behavior evidenced by the current source, configuration, migrations, and tests. Proposed fixes and unresolved choices live in `TASKS.md`.

## System shape

Guilders is a Bun 1.3.9 workspace with five apps and three shared packages:

- `apps/api`: Elysia 1.4 on Cloudflare Workers; also scheduled jobs, queue consumption, provider callbacks, MCP dispatch, and a chat-rate-limit Durable Object.
- `apps/dashboard`: TanStack Start/Router, Vite, React 19, React Query, and Zustand on a Cloudflare Worker. It is not Next.js.
- `apps/docs`: Fumadocs on Next.js 16, statically exported; authored MDX plus OpenAPI fetched at build time.
- `apps/website`: Astro static marketing site.
- `apps/mobile`: Expo Router/React Native preview client, without deployment workflow or tests.
- `packages/migration-contract`: the provisional MoneyMoney bundle v1 schema, canonical section checksums, and transport-neutral validation shared by the future exporter and importer.
- `packages/transactional`: React Email templates used by API auth mail hooks.
- `packages/tsconfig`: shared TypeScript presets.

## Request and data flow

```text
Dashboard / Mobile / API clients
          |
          v
Cloudflare Worker entry
  |-- /callback/* --> provider callbacks
  |-- /mcp --------> OAuth-authenticated MCP server/tools
  `-- other --------> Elysia app (/api, auth, OpenAPI)
                           |
              Better Auth + ownership checks
                           |
                  Drizzle / PostgreSQL

Provider callbacks/cron --> Cloudflare Queue --> sync/cleanup --> PostgreSQL
Document routes ---------------------------------------------> per-user R2
User webhooks -- waitUntil + HMAC ----------------------------> HTTPS targets
Chat --> Cloudflare AI Gateway --> model; tools --> user-scoped services
```

The dashboard uses a typed, credentialed Eden client; a protected-route server function forwards session cookies to the API. Mobile stores Better Auth cookies in Expo SecureStore and forwards them through its API wrapper.

## Persistence and ownership

PostgreSQL is authoritative for financial/application records. Authored Drizzle schemas are in `apps/api/src/db/schema/`; generated migrations are in `apps/api/drizzle/`. Tests migrate in-memory PGlite under `USE_PGLITE=1`; production uses `node-postgres`.

```text
provider --> institution
user --> provider_connection --> institution_connection --> account --> transaction
                                  |                      `--> balance_snapshot
                                  `--> institution
```

- Accounts belong directly to users and may link to an institution connection. Composite foreign keys keep account parents and institution connections within the same user.
- Transactions and balance snapshots belong to accounts. Categories and merchants are user-owned transaction metadata.
- Conversations, document metadata, webhook registrations, auth/OAuth state, and provider connections are directly user-scoped. Institution-connection ownership is derived through its provider connection.
- `institution_connection` stores immutable owner/provider shadows derived from its provider connection. Composite PostgreSQL foreign keys require the exact provider on both the institution and provider connection and the exact account owner; an insert trigger validates the chain and preserves migrate-before-deploy compatibility. Connection create/reconnect/refresh and sync also resolve the exact owned chain before provider calls. Provider transaction fetches are bound to the exact local account, user, and institution connection.
- Provider registration stores upstream credentials only in `provider_connection`. Public provider-connection and nested institution-connection DTOs expose only connection ID, provider ID, and timestamps; their handlers select only those public columns. Registration and SnapTrade connection errors discard arbitrary upstream text before logs or API responses.
- Teller and EnableBanking authorization attempts live in `provider_authorization_attempt`. Each signed opaque state carries only version, random JTI, issue time, and expiry; PostgreSQL binds it to the exact user, live Better Auth session, provider, institution, operation, and reconnect/refresh target. Completion must present the same authenticated session and atomically consumes the attempt with `DELETE ... RETURNING` before any provider exchange or local mutation. Attempts expire after at most ten minutes and no later than their initiating session.
- Document blobs live in the per-user `USER_BUCKET` R2 binding.
- Currency, rate, country, provider, and institution tables are shared reference data.

Application authorization must enforce ownership where foreign keys cannot express it.

## Subsystems and dependencies

### Authentication

Better Auth provides email/password, bearer/session, API keys, JWT, 2FA, passkeys, Expo, an OAuth provider for MCP, and optional Stripe. Resend handles auth mail. User creation seeds categories; deletion queues provider/file cleanup. Most feature routes use shared auth middleware plus ownership predicates. The middleware resolves session/bearer credentials before an `x-api-key`, verifies API keys through Better Auth, and applies the Cloudflare limit exactly once to `user:<verified user ID>`; extra or rotating credential text cannot choose a bucket. API keys use that same application quota instead of Better Auth’s separate per-key quota. Provider authorization initiation/completion requires a persisted browser session and rejects API-key principal contexts. Auth, well-known metadata, OAuth pages, and OpenAPI include intentionally public surfaces.

### Financial data and providers

Implemented adapters are EnableBanking, SnapTrade, and Teller. EnableBanking/Teller are pull-based; SnapTrade is holdings/webhook oriented. EnableBanking callbacks dispatch before Elysia, authenticate the returning Better Auth session, and consume the persisted authorization attempt before acting. Teller initiation is dashboard-only: the API requires the configured dashboard Origin, returns state separately from a constant callback URL, and the dashboard accepts credentials only from the exact Teller iframe before sending them in an authenticated, no-referrer JSON POST. The completion route again requires the configured Origin and initiating session, consumes state before persistence, never returns credentials or state, and is omitted from public OpenAPI. Legacy Teller callback GET requests are rejected; signed webhook POST remains on that path. Provider events and cleanup use `guilders-webhook-events` with batching, retries, and a DLQ.

Schedules run hourly rate sync via Frankfurter, daily institution sync, six-hour connection sync, and daily balance snapshots.

### AI and MCP

Chat persists conversations and streams through Cloudflare AI Gateway. Shared MCP definitions are adapted into AI SDK tools; currently a client-supplied `readOnly` choice controls mutation-tool inclusion. A Durable Object enforces weekly chat limits.

`/mcp` verifies Better Auth JWT access tokens against the configured issuer, local JWKS, and exact MCP audience before trusting the subject or signed scope claim. The authorization server and protected-resource metadata advertise explicit `read` and `write` grants. `read` registers the nine read-only tools; `write` independently registers the twelve create/update/delete tools. Missing, non-string, empty, OIDC-only, and unknown scopes register no financial tools. Dynamic client registration defaults omitted scopes to identity-only `openid`, so financial capability always requires an explicit authorization request and consent.

### Billing, mail, storage

Stripe is optional through Better Auth; Resend sends transactional mail; R2 stores blobs; Workers, Queues, and Durable Objects provide runtime infrastructure.

## Invariants

- Constrain every user-scoped operation to its authenticated owner, directly or through an aggregate.
- Provider identifiers, connection links, sync locks, and credentials are server-managed.
- Treat callbacks, webhooks, uploads, descriptions, documents, and AI arguments as untrusted.
- Never place secrets in DTOs, URLs, logs, exports, or client state.
- MCP/AI writes require explicit authorization and fail closed when absent/unknown.
- Synced records may lock provider-controlled fields; public manual-account DTOs are exact allowlists.
- Currency conversion and liability sign are explicit in aggregate calculations.
- Keep authored schemas and generated migrations synchronized.

## CI and deployment

PR CI runs root lint/format, validates that local PostgreSQL requires a non-default password and binds loopback by default, runs API and migration-contract tests, selected typechecks, and dashboard/docs/website/transactional builds. Dashboard/mobile typechecks are omitted; mobile has no build/test; sensitive API areas have limited coverage.

API deploy runs migrations before Worker deploy. Dashboard, docs, and website deploy independently by path filter; docs may redeploy after API deploy to refresh OpenAPI. No workflow deploys mobile. Root-manifest-only changes may miss affected deploys.

## Known seams and limitations

- `SEC-*` in `TASKS.md` tracks vulnerable dependencies, connection ownership/credential storage, permissive CORS/scope behavior, rate-limit bypass, SSRF, document hardening, and AI mutation policy.
- Provider secrets are plaintext `varchar`; encryption and rotation remain proposed under `SEC-007`.
- Connection ownership/provider composite constraints are implemented, but production rollout remains human-reviewed: run the restricted preflight, prove backup/restore, and approve transactional index-lock time using `docs/CONNECTION_INVARIANTS.md`.
- User webhooks deliver directly under `waitUntil`, not the retrying provider-event queue.
- Self-hosting automation provisions PostgreSQL only, not the full stack. Its default requires a generated password and binds to IPv4 loopback; external publication is explicit. Existing volumes initialized with the former default require an interactive role-password rotation because image initialization variables do not update persisted roles.
- Documentation has stale providers, endpoints, variables, fields, and commands.
- API tests cover core routes/basic MCP plus provider authorization-state and callback trust boundaries; provider callback business cases, queues, cron, chat, billing, and webhooks still have gaps. Other apps have no tests.
- Mobile is provisional, absent from CI/deploy, and has a likely dead misspelled `app.configg.ts` beside `app.json`.
- The provisional MoneyMoney bundle contract and synthetic contract fixtures are implemented, but no exporter or importer exists and real MoneyMoney plist behavior is not yet validated. Its domain guide is `docs/MONEYMONEY_MIGRATION.md` and authoritative status is in `TASKS.md`.

Proposed remedies, dependencies, verification, and human review are maintained only in `TASKS.md`.
