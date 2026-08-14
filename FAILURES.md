# Failure Learning Log

Record reusable lessons from mistakes, regressions, environment problems, misleading checks, collisions, or user corrections. Do not include secrets or large raw logs. Update an existing entry when it repeats.

## Entry template

### F-NNN — Short specific title

- Date:
- Context:
- Symptom:
- Cause:
- Correction:
- Prevention:
- Evidence:
- Status: Resolved, mitigated, monitoring, or investigating

## Entries

### F-001 — Declared Bun toolchain absent from the base environment

- Date: 2026-08-14
- Context: Control-plane bootstrap and SEC-002 verification.
- Symptom: `bun --version` failed with `/bin/sh: bun: not found`.
- Cause: The runner did not provide the repository's declared Bun 1.3.9 toolchain or dependencies.
- Correction: Downloaded the exact Bun 1.3.9 binary to `/tmp`, restored executable mode, and installed the frozen lockfile.
- Prevention: Check `command -v bun` and version before planning checks; provision exactly `package.json`'s version and never call blocked checks passing.
- Evidence: `package.json` declares `bun@1.3.9`; the temporary binary reports `1.3.9` and installed 4,541 packages from the frozen lock.
- Status: Mitigated

### F-002 — Repository edit helper cannot start in this runner

- Date: 2026-08-14
- Context: Creating persistent control-plane files and implementing SEC-002/SEC-003.
- Symptom: Direct and shell-invoked `apply_patch` failed before reading a target because `bwrap` could not create a namespace.
- Cause: The runner disables the unprivileged namespace required by the edit helper.
- Correction: Confirmed status remained unchanged, used controlled exact-content writes, and required formatter plus full diff inspection.
- Prevention: Try one small edit first; if the same namespace error recurs, record the fallback and validate every write with formatter, `git diff --check`, and direct inspection.
- Evidence: `bwrap: No permissions to create a new namespace` recurred when the SEC-003 patch helper attempted to read an in-worktree source file.
- Status: Mitigated

### F-003 — Active worktree vanished during verification

- Date: 2026-08-14
- Context: First parallel SEC-002 test/typecheck run after dependency installation.
- Symptom: The configured worktree path disappeared; its parent remained, and Git no longer listed it.
- Cause: Runner/worktree lifecycle failure; no repository command issued by the task intentionally removed it.
- Correction: Verified the original status had been clean, reconstructed a detached registered worktree at exact commit `bf9b18a`, reinstalled the frozen lockfile, and reapplied/reverified the inspected changes.
- Prevention: Confirm the worktree is registered before long verification; after unexpected process failures, verify `pwd`, status, HEAD, and worktree registry before any recovery; never continue in a different checkout.
- Evidence: `git worktree list --porcelain` omitted the path; reconstruction returned HEAD `bf9b18a`; subsequent checks run in the restored path.
- Status: Resolved

### F-004 — Elysia normalization hid fail-closed DTO behavior

- Date: 2026-08-14
- Context: SEC-002 public account allowlist.
- Symptom: An exact TypeBox allowlist with `additionalProperties: false` still returned 200 for reserved fields because Elysia stripped them before validation.
- Cause: Elysia 1.4 normalizes request objects by default.
- Correction: Added a route transform that inspects raw parsed keys before schema normalization and throws a 422 for unexpected fields.
- Prevention: Security-sensitive DTO tests must assert rejection, not only absence from persistence; inspect framework normalization order when exact input rejection is required.
- Evidence: The first focused run failed 8/16 tests with received 200; the corrected focused run passed all 16.
- Status: Resolved

### F-005 — Inline PATH assignment did not cover chained checks

- Date: 2026-08-14
- Context: Broader SEC-002 verification with temporary Bun.
- Symptom: The first command passed, but a chained `bun` command failed with `bun: not found`, so API typecheck/root lint did not run in that invocation.
- Cause: `PATH=... command1 && command2` scopes the assignment to `command1` only.
- Correction: Reran each check with the absolute Bun path.
- Prevention: With a temporary toolchain, invoke the absolute binary for every chained command or export a task-specific PATH in a script scope; report results per command.
- Evidence: Full API tests and format check passed before exit 127; explicit reruns were used for the remaining gates.
- Status: Resolved

### F-006 — Provider mocks concealed an internal credential-log path

- Date: 2026-08-14
- Context: SEC-004 provider-response and registration redaction.
- Symptom: Route tests proved generic registration responses but an independent review found the real SnapTrade adapter still logged and returned arbitrary SDK error text during auto-registration.
- Cause: The negative route test mocked the provider boundary itself, so it could not observe provider-internal logs or propagation through `connect`.
- Correction: Sanitized SnapTrade register/connect/refresh errors and connection-create propagation; added a credential sentinel at the mocked SDK client while exercising the real provider and both registration routes.
- Prevention: For secret-redaction checks, inject sentinels at the lowest untrusted adapter and exercise every real propagation layer; a mock of the boundary under review cannot prove its internal logging behavior.
- Evidence: Focused provider/route suites pass 19/19, API typecheck passes, and independent re-review found no remaining SEC-004 findings.
- Status: Resolved

### F-007 — Raw Better Auth session tokens are not valid cookies

- Date: 2026-08-14
- Context: SEC-005 callback-session browser-flow verification.
- Symptom: Callback tests passed with a bearer header but failed with a manually constructed cookie even though the stored session token was valid.
- Cause: Better Auth signs the session-token cookie value; placing the raw database token in `better-auth.session_token` cannot authenticate a browser request.
- Correction: Built the test cookie from Better Auth's configured cookie name and HMAC signature, then exercised Teller and EnableBanking callbacks through that cookie path.
- Prevention: Session-cookie tests must use an actual `Set-Cookie` value or the auth library's signing/configuration primitives; never treat a persisted bearer token as a cookie value.
- Evidence: The raw-cookie focused run failed both callback cases with `Missing callback session`; the signed configured cookie restored authenticated callback behavior.
- Status: Resolved

### F-008 — Origin-gated tests can stop before the intended security boundary

- Date: 2026-08-14
- Context: SEC-006 Teller dashboard-Origin enforcement.
- Symptom: An existing reconnect ownership test expected a 404 but received the new 403 Origin rejection.
- Cause: The fixture omitted the trusted dashboard Origin, so the request correctly stopped before its intended ownership assertion.
- Correction: Added the trusted Origin only to tests intended to exercise deeper Teller boundaries and kept separate missing/untrusted-Origin negatives.
- Prevention: For layered security routes, supply all outer trust prerequisites when testing an inner invariant; separately assert each outer rejection and that downstream provider work does not run.
- Evidence: The first focused SEC-006 run failed 1/28; the corrected four-file suite passed 28/28.
- Status: Resolved

### F-009 — PostgreSQL container variables do not rotate persisted credentials

- Date: 2026-08-14
- Context: SEC-012 secure local PostgreSQL defaults.
- Symptom: Replacing the Compose password or database user appears to secure configuration but does not update an existing `guilders_postgres_data` volume; changing the user can leave the expected role absent.
- Cause: The official PostgreSQL image applies `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` only while initializing an empty data directory.
- Correction: Kept the existing `postgres` role and `guilders` database identity, required a generated password for fresh starts, bound the port to loopback, and documented an interactive `\\password postgres` rotation for existing volumes.
- Prevention: Treat container initialization variables as bootstrap-only; document and exercise a data-preserving credential-upgrade path, keep readiness checks secret-free, and verify authentication separately from `pg_isready`.
- Evidence: `docker-compose.yml`, the existing-volume runbook in `README.md` and `apps/docs/content/docs/self-hosting.mdx`, and the rendered configuration security check.
- Status: Mitigated

### F-010 — Migration-before-deploy can break the still-running writer

- Date: 2026-08-14
- Context: SEC-017 added required connection identity columns while the API workflow runs database migrations before deploying the matching Worker.
- Symptom: A direct generated `ADD COLUMN ... NOT NULL` migration would fail on existing rows, and after commit the previous Worker would omit the required columns until the new deployment completed.
- Cause: Schema and writer compatibility were considered only at the final state, not across the workflow's intermediate migrate-before-deploy state.
- Correction: Reordered the transactional migration to add nullable shadows, preflight, backfill, and constrain them; added a validating insert trigger that derives omitted values for the previous Worker while new writers dual-write exact identity.
- Prevention: Review every migration against actual deployment ordering and failed-deploy behavior; test both rollback on dirty legacy data and the previous writer's insert shape.
- Evidence: API deploy workflow ordering, SEC-017 migration rollback/legacy-insert tests, and `docs/CONNECTION_INVARIANTS.md`.
- Status: Mitigated

### F-011 — Credential presence is not a verified rate-limit principal

- Date: 2026-08-14
- Context: SEC-008 mixed session/bearer and API-key authentication.
- Symptom: Adding a new bogus `x-api-key` to every authenticated request skipped the user bucket and selected a fresh header-derived bucket.
- Cause: A pre-authentication hook trusted raw credential text while the authenticated branches treated header presence as proof that a different limiter had applied.
- Correction: Removed the raw-header limiter, restored explicit Better Auth API-key verification, chose session/bearer precedence, and charged exactly one shared `user:<verified user ID>` bucket after authentication.
- Prevention: Rate-limit keys must be derived only from verified principals; test mixed credentials, rotating invalid values, multiple valid keys for one user, exhaustion, and the absent-binding path.
- Evidence: `apps/api/src/middleware/auth.ts`, `apps/api/src/middleware/rate-limit.ts`, and `apps/api/test/routes/rate-limit.test.ts`.
- Status: Resolved

### F-012 — Declared OAuth scopes must match verified runtime grants

- Date: 2026-08-14
- Context: SEC-009 MCP authorization.
- Symptom: Tokens with missing, unknown, or undecodable scopes received read tools, while dynamic registration and consent did not share an explicit financial-scope contract.
- Cause: Tool registration used a permissive fallback and scope text was decoded separately from the authenticated token verification boundary.
- Correction: Declared `read` and `write` in the OAuth provider and resource metadata, defaulted omitted registrations to identity-only, derived grants only from issuer/audience/JWKS-verified payloads, and registered exact tool sets without a fallback.
- Prevention: Define the same scope vocabulary at issuance, metadata, consent, verification, and capability registration; test omitted, malformed, OIDC-only, unknown, read-only, write-only, combined, and denied-tool cases. MCP tool-call denial is returned as an `isError` result envelope, not necessarily a top-level JSON-RPC error.
- Evidence: MCP, OAuth metadata, and dynamic-registration regressions under `apps/api/test/`; dashboard consent production build.
- Status: Resolved
