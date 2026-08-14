# Guilders Task Board

Single authority for planned work and status. Ready work is ordered top to bottom. Keep at most one implementation slice `In Progress`; audits/reviews may run in parallel.

States: `Backlog`, `Ready`, `In Progress`, `Human Review`, `Blocked`, `Done`.

## In Progress

None.

## Ready — ordered

### SEC-010 — Restrict credentialed CORS (P1)

- Outcome: Only configured trusted origins receive credentialed browser responses.
- Current gap: API reflects all origins with credentials.
- Sources: API app, env config/examples, deployed clients, CORS history.
- Acceptance: Environment allowlist; untrusted/null origins get no credentialed headers; production/local clients work; non-browser API-key use remains; preflight tests.
- Dependencies: Deployed origin inventory.
- Verification: CORS/API checks and lint/format.
- Documentation: Environment/self-hosting.
- Review: Human operational origin confirmation.

### SEC-013 — Enforce category-parent ownership (P2)

- Outcome: Categories reference only same-user non-cyclic parents.
- Current gap: Create validates ownership; update does not, and DB lacks an analogous composite constraint.
- Sources: category routes/schema/migration/tests.
- Acceptance: Reject cross-user/missing/self/cyclic parents; prefer DB constraint; safely handle existing rows; two-user tests.
- Dependencies: Existing-data audit before migration.
- Verification: Category tests, migration/API checks.
- Documentation: Ownership invariant.
- Review: Security/migration review.

### SEC-014 — Sanitize global API errors (P2)

- Outcome: Safe stable client errors with correlated operator diagnostics.
- Current gap: Global handler forces 500 and can return raw exceptions.
- Sources: API app, error utilities/tests.
- Acceptance: Preserve intentional safe statuses; generic unexpected response + correlation ID; stack/SQL/path/provider/secret data stays in structured server logs; injected-failure tests.
- Dependencies: Minimal correlation convention.
- Verification: Error/API checks and lint/format.
- Documentation: API error contract.
- Review: Security/compatibility review.

### SEC-015 — Harden document uploads, previews, and headers (P2)

- Outcome: Validate and safely serve documents without runtime third-party viewer code.
- Current gap: Client MIME is trusted, `nosniff` is not explicit, and PDF worker loads from unpkg.
- Sources: document routes/R2, dashboard preview, Worker headers.
- Acceptance: Magic-byte/type/size checks; safe disposition/`nosniff`; bundled version-matched worker; deliberate CSP/frame/referrer/HSTS; spoofed-MIME tests and browser preview.
- Dependencies: Supported formats/sizes and header layer decision.
- Verification: Document/API/dashboard checks, build, browser test.
- Documentation: Upload/browser-security policy.
- Review: Security and human CSP/browser review.

### TEST-001 — Restore complete monorepo CI verification (P2)

- Outcome: CI typechecks maintained TypeScript apps and covers sensitive boundaries proportionally.
- Current gap: Dashboard/mobile typechecks omitted; mobile/non-API tests absent; sensitive API route gaps.
- Sources: PR workflow, manifests, tests.
- Acceptance: Add dashboard typecheck; decide mobile gate; incrementally cover providers/callbacks/queue/cron/chat/billing/webhooks; bounded runtime.
- Dependencies: Resolve baseline dashboard/mobile errors.
- Verification: Workflow syntax and represented local commands.
- Documentation: AGENTS verification matrix.
- Review: Human CI runtime/mobile-support decision.

### DOC-001 — Reconcile stale user documentation (P2)

- Outcome: Docs match frameworks, providers, routes, variables, models, and deployment.
- Current gap: SaltEdge, old fields/endpoints, encrypted-secret claim, `API_URL`, unsupported commands, and full-stack compose claims are stale.
- Sources: README, app docs, source/config/manifests.
- Acceptance: Correct contradictions; label aspirational work proposed; verify commands/config; docs build.
- Dependencies: Apply after credential/self-host security changes.
- Verification: Docs typecheck/build and link/command review.
- Documentation: Documentation-only.
- Review: Editorial/product review.

### OPS-001 — Correct deployment path filters (P2)

- Outcome: Root/shared dependency changes trigger affected deployments.
- Current gap: Deploy filters omit root `package.json`; docs filters omit shared inputs.
- Sources: deploy workflows, manifests, lockfile.
- Acceptance: Cover root manifest, lock, shared packages, and app inputs without unrelated deployment storms.
- Dependencies: None.
- Verification: YAML parse and changed-path scenarios.
- Documentation: Architecture deployment section.
- Review: Operational review.

## Human Review

### SEC-017 — Enforce connection ownership and provider consistency in PostgreSQL (P1)

- Outcome: PostgreSQL rejects cross-user account-to-connection links and institution/provider mismatches even if an application writer is defective.
- Automated status: Implemented but not deployed. `institution_connection` has immutable owner/provider shadows; composite foreign keys bind it to the exact provider connection and institution, while a composite account foreign key enforces the account owner. An insert trigger independently validates/derives identity and preserves the previous Worker's insert shape during migrate-before-deploy.
- Sources changed: Connection/account/provider/institution schemas and generated migration/snapshot; Teller, EnableBanking, and SnapTrade writers; explicit public relation DTOs; preflight and database tests; architecture, decision, failure, and rollout records.
- Acceptance evidence: The preflight reports every inconsistent row by internal row IDs and exits nonzero; dirty migration rolls back both shadows; clean populated legacy rows backfill; old/new insert shapes work; provider, owner, account-link, and identity updates fail with PostgreSQL SQLSTATEs; manual accounts remain valid; connection deletion cascades linked accounts but not manual accounts; SnapTrade and callback/completion writers persist exact shadows; public runtime and OpenAPI DTOs exclude internal identity.
- Verification: SEC-017 database suite 7/7 and latest database/route focused suite 24/24 passed; complete API suite 21 files and 127/127 tests passed before the final explicit OpenAPI-model correction, which its focused route regression then passed; API typecheck, dashboard production build, root lint/format, and `git diff --check` passed.
- Documentation: `docs/CONNECTION_INVARIANTS.md` records preflight, invariant, maintenance-window rollout, smoke checks, and approved rollback; `DEC-001` records immutable identity and migrate-before-deploy compatibility; F-010 records the reusable deployment-order lesson.
- Independent review: Constraint, migration order, trigger, backfill, dual-write, cascade/update, and runtime redaction design passed review. The reviewer found a raw OpenAPI component leak and overly detailed preflight identity output; both were corrected with exact contract coverage and minimized row-only reporting. Final re-review found no remaining findings and independently passed the 24/24 focused suite and diff check.
- Human review required: Confirm SEC-003 is deployed; run the restricted production preflight with zero violations; prove backup/restore; measure affected tables and approve a maintenance/lock budget for transactional unique-index creation; exercise the exact migration and provider/account flows on real PostgreSQL staging. Do not deploy the migration or mark Done until these approvals and checks are recorded.

### MM-001 — Define and test the MoneyMoney migration contract (P0)

- Outcome: A versioned, checksum-protected migration bundle and explicit supported/unsupported field matrix make later imports deterministic and auditable.
- Automated status: Provisional bundle v1 is implemented in a shared package. It uses strict normalized records, per-section canonical SHA-256 hashes, a content hash binding source-instance and manifest metadata to all data, source/reference validation, and a migration-only identity namespace that excludes provider-managed identifiers.
- Current gap: The checked-in `en-US`/`de-DE` fixtures are synthetic. Real privacy-reviewed anonymized plists, the installed AppleScript dictionary, identifier stability/derivation, locale/date/DST/decimal/sign behavior, pending transitions, category hierarchy, transfers/splits, archived records, and portfolio semantics remain unverified.
- Sources changed: `packages/migration-contract/**`, `docs/MONEYMONEY_MIGRATION.md`, workspace lock, PR CI, `AGENTS.md`, and `docs/ARCHITECTURE.md`.
- Acceptance evidence: Strict version/record schemas; explicit source-ID origin and source-instance namespace; lowercase digest enforcement for derived IDs; exact count/section/content checksums; duplicate/dangling/cycle rejection; proposed account mapping consistency; provider-managed fields rejected; unsupported and provisional mappings documented without claiming import support.
- Verification: Migration-contract tests 11/11 passed; package typecheck passed; frozen-lockfile install passed; root lint and format check passed; `git diff --check` passed. PR workflow matrix change was inspected, but no standalone YAML parser was available locally.
- Documentation: Added the official-evidence boundary, field matrix, bundle/checksum contract, identity/mapping invariants, Guilders import seams, and live-validation checklist.
- Independent review: Two medium integrity findings (unbound source-instance metadata and unconstrained derived IDs) plus low documentation/coverage findings were fixed. Final re-review found no remaining automated findings and independently passed 11/11 tests, package typecheck, root format, and diff checks.
- Human review required: With an authorized MoneyMoney installation, capture the Script Editor dictionary and privacy-approved anonymized account/category/transaction/portfolio plists for at least `de-DE` and `en-US`; validate keys, stability, locale/date/sign/pending behavior, and portfolio semantics. Decide source-instance derivation, raw-field retention, pending/transfer/split/category-collision/account-type/liability/archived/portfolio policies. Do not mark Done or start dependent full-fidelity import work until these are resolved.

### SEC-012 — Secure default local PostgreSQL exposure (P1)

- Outcome: Default local PostgreSQL no longer exposes a predictable credential on all interfaces.
- Automated status: Implemented. Compose requires a non-empty scoped password with no fallback, retains the existing role/database identity for volume compatibility, binds to IPv4 loopback by default even when bind/port overrides are empty, and allows external binding only through an explicit override.
- Sources changed: `docker-compose.yml`, root/API env examples, README and self-hosting docs, Compose security checker/PR gate, AGENTS/architecture/failure guidance.
- Acceptance evidence: Missing password fails with the named interpolation error; rendered default is exactly `127.0.0.1:5432`; the old `postgres` password and all-interface binding fail the checker; healthcheck contains no password; `0.0.0.0` is explicit and documented with firewall/TLS/private-network warnings; existing-volume rotation is interactive and data-preserving.
- Verification: Checksum-verified official Docker Compose v5.4.0 passed valid/default/empty-override renders; missing-secret negative failed as intended; checker positive and insecure-default negatives passed; root lint/format and `git diff --check` passed; docs typecheck and production build passed (20/20 static pages).
- Documentation: Corrected current DB-only self-host scope, generated-password setup, authenticated migration smoke, loopback/external boundaries, destructive-volume warning, and existing-volume password rotation. F-009 records the bootstrap-only environment lesson.
- Independent review: No implementation findings; independently reproduced all static Compose/checker cases and passed root/docs checks.
- Human review required: On a host with a Docker daemon and `psql`, prove authenticated local TCP, rejection on a non-loopback host interface, and an old `postgres/postgres` volume rotation that preserves data and succeeds only after `\\password postgres`. Review developer compatibility. Do not mark Done until these runtime checks pass.

### SEC-006 — Stop transporting Teller access tokens in URLs (P0)

- Outcome: Teller access tokens are transported only in an authenticated request body and never in connection/callback URLs or public responses.
- Automated status: Implemented. Authorization state is returned separately from a constant callback URL; the configured dashboard Origin is required for Teller initiation and completion; the exact Teller iframe source is required; the state-bound session is atomically consumed before credential persistence; legacy GET completion fails with 405; signed webhook POST remains.
- Sources changed: Teller provider/connection/callback flow; shared completion service; dashboard dialog and all three callers; callback security headers; route/provider/callback tests; architecture and failure records.
- Acceptance evidence: Exact sensitive-body allowlist; generic scoped parse/validation errors; no-store/no-referrer/nosniff on canonical and trailing-slash completion plus initiation responses; token/state sentinels absent from bodies/logs; wrong user, other live session, missing/untrusted Origin, malformed/extra body, sequential/concurrent replay, duplicate provider names, exact reconnect target, callback URL, legacy GET, and signed mapped webhook cases fail or succeed as intended.
- Dependencies: SEC-005 complete.
- Verification: Focused SEC-006 suite 29/29; full API suite 45 suites and 121/121 tests; API typecheck passed; dashboard production build passed; root lint and format check passed; `git diff --check` passed. Dashboard standalone typecheck still has the documented pre-existing Cloudflare/router/chart/query baseline failures and produced no SEC-006-specific dashboard error.
- Documentation: Updated the provider/browser trust boundary in `docs/ARCHITECTURE.md`; recorded layered Origin-test guidance in `FAILURES.md`.
- Independent review: Initial medium trailing-slash header/error gap and two low review items were fixed; final re-review found no remaining automated findings.
- Human review required: In a Teller sandbox, complete connect, reconnect, and refresh from the deployed dashboard; inspect browser Network/history/referrer data and Cloudflare request/application logs to confirm no access token appears in any URL or log; confirm the authenticated body POST succeeds and sync is queued. Do not mark Done until this smoke test passes.

### SEC-001 — Upgrade vulnerable auth and server-function dependencies (P0)

- Outcome: No deployed identified exploitable Better Auth/OAuth or TanStack server-function advisory remains.
- Current gap: Lock has mixed Better Auth 1.5.3/1.5.4 and `@tanstack/start-server-core@1.166.2`; identified issues include OAuth refresh replay/client auth, registration, redirect XSS, audience binding, and server-function handling.
- Sources: manifests/lock, auth/OAuth config, server functions, auth/MCP tests.
- Acceptance: One supported compatible Better Auth family release containing all approved fixes; TanStack at/above fixed release; no old duplicate runtime; authoritative scan; session/bearer/API-key/passkey/OAuth/MCP/optional Stripe/Expo/server-function flows; residual reachability, deployment, revocation, and dynamic-registration policy documented.
- Dependencies: Human release selection because the identified audience fix was beta-line during audit; decide unauthenticated dynamic registration and token revocation. Temporary Bun 1.3.9/network are available this session.
- Verification: Fresh install/scan, full API checks, dashboard typecheck/build, root gates, OAuth negative tests.
- Documentation: Auth baseline and migration/revocation notes.
- Review: Security and human release/operations approval.

### SEC-007 — Encrypt and rotate provider credentials (P0)

- Outcome: DB compromise alone does not expose provider credentials; safe rotation without account loss.
- Current gap: Plaintext `varchar`, no encryption/rotation, contrary to docs.
- Sources: provider-connection schema/adapters, env/bindings, migrations, exports/cleanup.
- Acceptance: Authenticated envelope encryption with versioned key IDs; centralized decryption; no plaintext logs; migration, rollback, recovery, upstream rotation; tamper/mixed-key tests; docs corrected.
- Dependencies: SEC-004/006 and human key-management/rotation choice.
- Verification: Crypto/migration/regression/runbook checks.
- Documentation: Trust boundary and rotation runbook.
- Review: Human security/operations approval.

### SEC-011 — Constrain webhooks against SSRF/fan-out (P1)

- Outcome: Webhooks cannot reach internal infrastructure or amplify uncontrolled requests.
- Current gap: HTTPS-only validation; no private/DNS/redirect/count/concurrency/retry bounds; direct `waitUntil` fan-out.
- Sources: webhook routes/utilities/schema, delivery library, queue.
- Acceptance: Block private/link-local/loopback/multicast/metadata/encoded IPv6; Workers DNS-rebinding defense; redirect validation/disable; endpoint/body/concurrency/retry caps; queued DLQ delivery; adversarial tests.
- Dependencies: Human egress and queue design choice.
- Verification: URL/DNS/redirect/fan-out/queue/API checks.
- Documentation: Delivery guarantees/restrictions.
- Review: Human platform/security approval.

### SEC-016 — Add trusted confirmation for AI mutations (P1)

- Outcome: Untrusted content/client flags alone cannot execute financial writes.
- Current gap: `readOnly: false` exposes mutations; model context includes untrusted data.
- Sources: chat/tool adapter, MCP metadata, advisor clients.
- Acceptance: Approved risk tiers; short-lived user-bound exact-action confirmation artifact, atomically consumed; untrusted-data isolation; tamper/replay/cross-user/argument-change/prompt-injection tests.
- Dependencies: Human confirmation UX/action policy.
- Verification: Chat/tool/adversarial and client checks.
- Documentation: AI safety/confirmation model.
- Review: Human product/security approval.

## Blocked

None.

## Backlog

Detailed proposed behavior for all `MM-*` work is preserved in `docs/MONEYMONEY_MIGRATION.md`; status and evidence live only here.

### MM-002 — Deliver a production-ready self-host workflow (P0)

- Outcome: A new user can run API, dashboard, PostgreSQL, migrations, and persistent storage through one documented workflow.
- Current gap: Compose provisions development PostgreSQL only; full-stack deployment, safe secrets, health checks, backup, restore, and rollback are absent.
- Sources: Compose, Worker/app manifests, env examples, self-hosting docs, deployment workflows.
- Acceptance: Full-stack services, health checks, persistent volumes, automatic migrations, generated-secret guidance, URL/TLS configuration, upgrade/backup/restore/rollback procedures, and a fresh-install account/transaction smoke test.
- Dependencies: SEC-012; coordinate R2-compatible document storage decisions.
- Verification: Rendered configuration, fresh-install smoke test, restart/persistence test, backup/restore exercise.
- Documentation: Replace fragmented self-host instructions with one supported runbook.
- Review: Human security and operations review.

### MM-003 — Build the MoneyMoney macOS export helper (P0)

- Outcome: A user exports supported MoneyMoney data into a validated portable bundle without editing scripts or modifying MoneyMoney.
- Current gap: No helper, packaging, permissions flow, or bundle producer exists.
- Sources: MM-001 contract, supported MoneyMoney AppleScript/property-list interface, macOS packaging/signing configuration.
- Acceptance: Export stable IDs and supported data; detect app/permission failures; never modify source data; redact logs; validate/summarize output; upload to a selected instance or save locally; provide safe reproducible installation/signing guidance.
- Dependencies: MM-001.
- Verification: Anonymized fixture tests, locale/permission/error tests, checksum validation, human macOS/MoneyMoney smoke test.
- Documentation: Installation, privacy, permissions, and troubleshooting guide.
- Review: Human macOS security, signing, and MoneyMoney compatibility review.

### MM-004 — Add a transactional idempotent migration API (P0)

- Outcome: Valid bundles can be previewed, imported, retried, resumed, and rolled back without duplicates or unexplained partial state.
- Current gap: No migration endpoint, import-batch persistence, source-ID model, preview normalization, or rollback exists.
- Sources: MM-001 contract, API routes, DB schemas/migrations, ownership middleware, queue/background processing.
- Acceptance: Validate version/checksums before writes; normalize preview; import categories/accounts/transactions in order; persist batch/source IDs/outcomes/mappings; bound memory; report progress/errors; make retries idempotent and rollback batch-scoped.
- Dependencies: MM-001; SEC-003 ownership invariant.
- Verification: API/migration tests for malformed input, cross-user access, retries, interruption/resume, rollback, large histories, and atomic failure behavior.
- Documentation: Import API, persistence model, recovery semantics.
- Review: Independent security and migration review.

### MM-005 — Add a guided dashboard import wizard (P0)

- Outcome: Users preview, correct, confirm, monitor, and review a MoneyMoney migration through onboarding/settings.
- Current gap: No upload/preview/mapping/progress/reconciliation UI exists.
- Sources: MM-004 API, dashboard routes/components/query patterns, design system.
- Acceptance: Helper/upload entry paths; account/currency/balance/category/date/count/duplicate/unsupported previews; mapping corrections; progress and interruption recovery; actionable warnings; downloadable final report.
- Dependencies: MM-004 and stable preview contract.
- Verification: Component/integration tests, dashboard typecheck/build, accessibility checks, human end-to-end visual review.
- Documentation: User migration walkthrough.
- Review: Human product, visual, accessibility, and privacy review.

### MM-006 — Reconcile imports and prevent silent loss (P0)

- Outcome: Completion is blocked when source/destination counts, currencies, ranges, or balances have unexplained discrepancies.
- Current gap: No dry-run, per-currency reconciliation, discrepancy taxonomy, or confirmation-bound commit exists.
- Sources: MM-001 contract, MM-004 batch records, account/transaction/category schemas.
- Acceptance: Compare per-account/per-currency balances, counts, date ranges, uncategorized/pending/unsupported/skipped records; distinguish expected differences; require summary-bound confirmation; support read-only dry run.
- Dependencies: MM-004.
- Verification: Reconciliation unit/integration tests covering sign, currency, loss, duplication, and mismatch failures.
- Documentation: Reconciliation contract and operator troubleshooting.
- Review: Human finance-domain/product review.

### MM-007 — Add migration end-to-end release gates (P0)

- Outcome: A fresh self-host installation can complete representative migrations without loss, duplication, sign reversal, wrong ownership, or currency corruption.
- Current gap: No anonymized migration fixtures or end-to-end release workflow exists.
- Sources: MM-001 fixtures and MM-002 through MM-006 implementations, CI workflows.
- Acceptance: Cover locales, currencies, hierarchy, transfers, splits, pending/investment/closed accounts; test dry run, retry, malformed/checksum failure, cancellation/resume, rollback, and reconciliation blockers.
- Dependencies: MM-002 through MM-006.
- Verification: Automated fresh-install end-to-end suite and dashboard verification.
- Documentation: Release gate and fixture-maintenance guide.
- Review: Human release/security sign-off.

### MM-008 — Add a MoneyMoney CSV fallback importer (P1)

- Outcome: Users without the helper can import CSV through the same safe preview, deduplication, rollback, and reconciliation pipeline.
- Current gap: No locale-aware CSV parser/mapping interface exists.
- Sources: MM-004 pipeline, MoneyMoney CSV samples, dashboard import UI.
- Acceptance: Handle delimiter/quoting/encoding/translated headers/decimal/date/time-zone variants; automatic plus reusable manual mappings; require source/destination account distinction; disclose unavailable fidelity.
- Dependencies: MM-004 through MM-006.
- Verification: Locale/malformed/large-file/duplicate tests and dashboard mapping review.
- Documentation: CSV limitations and helper recommendation.
- Review: Human locale and product review.

### MM-009 — Preserve extended transaction details (P1)

- Outcome: Supported notes, tags, counterparties, dates, descriptions, bank metadata, and status survive migration without polluting core semantics.
- Current gap: The core transaction model cannot represent every anticipated source field and no source-metadata policy exists.
- Sources: MM-001 field matrix, transaction schema/API/UI.
- Acceptance: Add safe typed mappings where justified; preserve unfamiliar fields in bounded source metadata; define precedence and privacy; expose only useful understandable UI.
- Dependencies: MM-001 and MM-004.
- Verification: Schema/migration/round-trip tests and representative UI checks.
- Documentation: Field mapping and retention policy.
- Review: Human product/privacy and migration review.

### MM-010 — Migrate investment accounts and securities (P1)

- Outcome: Portfolio quantities, identifiers, costs, currencies, valuations, and cash subaccounts migrate without being misrepresented as cash transactions.
- Current gap: No verified MoneyMoney portfolio mapping or separate holdings reconciliation exists.
- Sources: MM-001 portfolio fixtures, account/holding model, provider brokerage semantics.
- Acceptance: Map ISIN/WKN/ticker where available; preserve quantity/cost/quote currency/valuation date; distinguish cash; reconcile holdings/valuations separately; report unsupported history.
- Dependencies: MM-001 and MM-004.
- Verification: Portfolio fixture, precision, currency, and reconciliation tests.
- Documentation: Supported investment matrix and limitations.
- Review: Human investment-domain review.

### MM-011 — Migrate statement documents when exportable (P1)

- Outcome: Authorized documents migrate with verified metadata and deterministic links, while ambiguous matches enter review.
- Current gap: Exportability, safe matching, and imported-document storage/backup behavior are unverified.
- Sources: MM-001 investigation, document routes/R2, MoneyMoney Statements interface.
- Acceptance: Use only supported/user-authorized exports; checksum/type/size validation; deterministic account/transaction matching; unassigned review queue; preserve safe metadata; include storage in backup/restore.
- Dependencies: MM-001, MM-004, MM-002, and SEC-015.
- Verification: Document security/matching/storage/restore tests and human source-export validation.
- Documentation: Document support, retention, and backup.
- Review: Human security/privacy and MoneyMoney review.

### MM-012 — Support safe incremental transition imports (P2)

- Outcome: Users can import newer or changed records during migration without duplicates or silent overwrites of Guilders edits.
- Current gap: No migration cursor/change-conflict model exists.
- Sources: MM-004 source IDs/batches and MM-006 reconciliation.
- Acceptance: Date/cursor-based incremental bundles; idempotent duplicate handling; changed-source conflict preview; confirmation before overwriting user edits; clearly not a permanent sync provider.
- Dependencies: MM-004 and MM-006.
- Verification: Repeated/incremental/conflict/replay tests.
- Documentation: Transition workflow and limitations.
- Review: Human product/data-integrity review.

### MM-013 — Publish migration and troubleshooting runbooks (P2)

- Outcome: Users can complete and verify migration, recover from common failures, roll back, and take a final backup without specialist help.
- Current gap: No end-to-end MoneyMoney guide or privacy-safe diagnostic procedure exists.
- Sources: Implemented MM tasks and self-host runbook.
- Acceptance: Screenshot-backed happy path; macOS permissions, large files, locales, mismatch/duplicate/unsupported troubleshooting; rollback/backup; printable final verification checklist; privacy-safe diagnostics.
- Dependencies: MM-002 through MM-008 behavior must be stable.
- Verification: Command/link review, docs typecheck/build, human novice walkthrough.
- Documentation: This task owns the user/operator guides.
- Review: Human editorial, support, and privacy review.

### MM-014 — Add opt-in privacy-safe migration metrics (P2)

- Outcome: Explicitly consenting users can report coarse quality signals without financial or identifying data leaving their instance.
- Current gap: No approved telemetry schema, consent flow, retention policy, or endpoint exists.
- Sources: Migration batches/error taxonomy, privacy policy, deployment configuration.
- Acceptance: Local diagnostics by default; explicit opt-in; only versions, duration, anonymous counts, and categorized errors; exclude values/descriptions/names/IDs/documents; inspect payload; support revocation/retention limits.
- Dependencies: Stable migration/error taxonomy and human telemetry decision.
- Verification: Payload allowlist/privacy negative tests, consent/revocation tests, operational review.
- Documentation: Exact collected fields, purpose, retention, disable/delete instructions.
- Review: Human product, legal/privacy, and security approval.

## Done

### SEC-009 — Make MCP scopes fail closed (P1)

- Outcome: MCP financial tools are registered only from explicit OAuth grants in an issuer-, audience-, and JWKS-verified access-token payload.
- Sources changed: Better Auth OAuth provider/registration configuration; MCP verifier and tool registration; protected-resource metadata; dashboard consent; MCP/OAuth tests; README, architecture, decision, failure, and task records.
- Acceptance evidence: Missing, non-string, empty, OIDC-only, and unknown grants advertise no financial tools; `read` registers exactly nine read tools; `write` independently registers exactly twelve mutation tools; both register all 21; ungranted calls return a tool-not-found error result. Invalid, opaque, expired, wrong-issuer, wrong-audience, or otherwise unverifiable tokens return generic 401; subject and scopes come only from the verified payload. Dynamic registration defaults omitted scope to `openid`, accepts explicit `read`/`write`, and rejects unknown scopes; both OAuth metadata surfaces advertise the same contract.
- Dependencies: Uses the installed Better Auth local JWT/JWKS verifier. Existing clients authorized without explicit financial grants must reauthorize; clients relying on the previous dynamic-registration default may need to register again. Dependency upgrades remain tracked by SEC-001.
- Verification: Focused MCP/OAuth suite 4 files and 26/26 tests; complete API suite 23 files and 152/152 tests; API typecheck passed; dashboard production build passed; root format check and lint passed; `git diff --check` passed.
- Documentation: Added explicit scope and compatibility guidance, fail-closed MCP architecture, DEC-003, and F-012.
- Review: Independent security/compatibility review found no remaining findings and independently passed focused tests, API typecheck, dashboard build, root gates, and diff check. A deployed signed-token/JWKS smoke test and consent component test remain non-blocking assurance gaps.

### SEC-008 — Close mixed-credential rate-limit bypass (P1)

- Outcome: Session, bearer, and API-key requests consume one stable verified-user quota; raw or extra credential headers cannot select or bypass a bucket.
- Sources changed: Better Auth API-key configuration; shared auth/rate-limit middleware; provider authorization guards and OpenAPI; Cloudflare binding mock and focused tests; AGENTS, architecture, API docs, decision, and failure records.
- Acceptance evidence: Session/bearer credentials are resolved before API keys; standalone keys are explicitly verified through Better Auth; invalid keys return 401 without a Cloudflare allocation; all accepted credentials call `user:<verified user ID>` exactly once; rotating bogus keys exhaust the same bearer/cookie bucket; multiple keys for one user share capacity while users remain separate; Better Auth’s second per-key quota is disabled; all four persisted-session provider authorization flows reject API-key contexts and public operations advertise bearer-only security.
- Dependencies: Uses the current Better Auth 1.5.4 verification API. Dependency upgrades and invalid-key log behavior remain tracked by SEC-001/SEC-014.
- Verification: Focused rate-limit/connection/Teller suite 32/32; complete API suite 22 files and 135/135 tests; API typecheck passed; docs typecheck and production build passed (20/20 static pages); root format check and lint passed; `git diff --check` passed.
- Documentation: Added the verified-principal guardrail, authentication/rate-limit architecture, API-key/provider-session boundary, DEC-002, and F-011.
- Review: Independent security/API review found no remaining findings and independently passed focused tests, API typecheck, root gates, and diff check. The expected generic Better Auth invalid-key error log is a non-blocking SEC-014 follow-up.

### SEC-005 — Make provider authorization state short-lived and single-use (P0)

- Outcome: Teller and EnableBanking callbacks complete only an exact, unexpired, single-use provider authorization attempt bound to the initiating user and Better Auth session.
- Sources changed: App-owned provider-authorization-attempt schema and generated migration; signed-state lifecycle; connection route/provider contracts; Teller/EnableBanking callbacks; callback/state/route tests; architecture and failure records.
- Acceptance evidence: Signed state exposes only version, random UUID JTI, issue time, and expiry; PostgreSQL binds provider, operation, user, institution, live session, and exact reconnect/refresh target; expiry is capped at ten minutes and session expiry; one atomic `DELETE ... USING ... RETURNING` validates and consumes before provider exchange or persistence; sequential/concurrent replay, expiry, tamper, unknown JTI, excessive lifetime, provider/user/same-user-session/institution/target misbinding, duplicate provider names, and revoked sessions fail closed; both callback families use the same lifecycle and signed cookie session.
- Dependencies: Existing PostgreSQL and Better Auth session storage; no new runtime binding/service.
- Verification: Focused state/callback/route/provider suites 29/29; full API suite 18 files, 41 suites, and 111/111 tests; API typecheck passed; root format check and lint passed; generated migration/snapshot and SQL inspected; `git diff --check` passed.
- Documentation: Updated the callback trust boundary, persistence model, maintained cookie flow, bearer-only callback limitation, and test coverage in `docs/ARCHITECTURE.md`; recorded the signed-cookie testing lesson in `FAILURES.md`.
- Review: Independent security review found one medium duplicate-provider-name persistence gap and one low documentation-byte issue; both were fixed, duplicate-name regressions were added, and final re-review found no remaining findings.

### SEC-004 — Remove provider credentials from API responses (P0)

- Outcome: Provider credentials stay server-side; public provider-connection responses expose only connection ID, provider ID, and timestamps.
- Sources changed: Provider/institution connection DTOs and explicit selects; connection registration/create routes; SnapTrade error handling; route/provider regressions; API compatibility, architecture, model, and task records.
- Acceptance evidence: Direct and nested connection handlers never materialize secret/user fields; registration update and insert persist the credential but return exact public metadata; OpenAPI and exported types omit `secret`/`user_id`; credential sentinels cannot reach direct registration, auto-registration response bodies, or logs; failed registration persists no credential row; ownership filters remain fail closed.
- Dependencies: None. At-rest encryption and key rotation remain separate human-reviewed work under `SEC-007`.
- Verification: Focused connection/provider suites 19/19; full API suite 16 files and 101/101 tests; API typecheck passed; dashboard build passed; docs typecheck/build passed; root format check and lint passed; `git diff --check` passed. Dashboard standalone typecheck still has its documented pre-existing Cloudflare/router/chart/query baseline failures and produced no SEC-004-specific provider DTO error.
- Documentation: Updated credential flow and plaintext-at-rest seam in `docs/ARCHITECTURE.md`; corrected the model claim; added the exact breaking response shape and migration note to the API reference; recorded the misleading provider-mock lesson in `FAILURES.md`.
- Review: Independent security/external-API review found one medium upstream-error propagation path; after provider-level sentinel coverage and sanitization, final re-review found no remaining findings. Removing `secret` and `user_id`, and changing `/connections/register`, are intentional beta API breaks documented for external clients.

### SEC-003 — Enforce connection ownership through sync and reconnect (P0)

- Outcome: Connection create/reconnect/refresh and shared sync paths resolve an exact owned account → institution connection → provider connection chain before provider or network calls, including with malformed legacy rows and duplicate upstream account IDs.
- Sources changed: Shared connection-ownership resolver; connection routes; pull/SnapTrade sync; Teller/EnableBanking transaction adapters and provider contracts; adversarial route/provider tests; architecture and task records.
- Acceptance evidence: Cross-user, provider-mismatch, institution-mismatch, and malformed provider/institution chains fail closed before provider calls; valid reconnect/refresh receives only the validated upstream connection; account/transaction inserts and updates force or filter the authenticated user, local account, and institution connection; duplicate provider account IDs under two users resolve only the exact local row and owner credential.
- Dependencies: SEC-002. PostgreSQL cannot express the transitive invariant with the current normalized keys; the justified staged constraint design, preflight inconsistent-row audit, backfill, and rollout review are `SEC-017`.
- Verification: Focused connection/provider suites 13/13; full API suite 16 files and 95/95 tests; API typecheck passed; root format check and lint passed; `git diff --check` passed.
- Documentation: Updated implemented persistence/ownership boundary and known DB seam in `docs/ARCHITECTURE.md`; updated repeated runner lesson in `FAILURES.md`.
- Review: Independent security/DB-design review completed after the initial medium test-coverage finding was fixed; final re-review found no remaining findings. No migration or production audit is claimed in this task.

### SEC-002 — Make provider-managed account linkage server-only (P0)

- Outcome: Public account create/update uses an exact allowlist and rejects provider linkage, account type, identity, timestamp, and lock fields before Elysia normalization; type remains server-derived.
- Sources changed: account route/types/tests, shared API test helper, dashboard add-account caller; invariants in AGENTS/architecture.
- Acceptance evidence: POST/PUT reject `institution_connection_id`, `provider_account_id`, and `type` with 422; tests prove no account creation or persisted-field change; valid manual create/update and liability derivation pass; internal provider sync paths are unchanged.
- Dependencies: None.
- Verification: Focused account suite 18/18; full API suite 82/82; API typecheck passed; root format check and lint passed; dashboard build passed. Dashboard standalone typecheck remains a documented pre-existing multi-file baseline failure, while its SEC-002-specific subtype mismatch was corrected.
- Documentation: Updated AGENTS and architecture.
- Review: Independent security re-review completed; both low findings were resolved and no findings remain. No product decision.
