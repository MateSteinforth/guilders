# Guilders Agent Guide

Guilders is an open-source, self-hostable personal-finance platform. The API and web dashboard are the primary maintained product surfaces; the documentation site and website support them, and the mobile app is provisional.

## Start here

Every agent must read, in order:

1. `README.md` for product intent and setup context.
2. `TASKS.md` for ordered work and current status.
3. `docs/ARCHITECTURE.md` for the implemented system model.
4. `FAILURES.md` for reusable environment and workflow lessons.
5. `docs/DECISIONS.md` for durable implemented decisions.
6. The nearest app/package README, manifest, tests, and source files relevant to the task.

Repository behavior outranks prose. Use evidence in this order: executable behavior and tests; source/configuration; schemas, migrations, fixtures, and build definitions; implemented decisions; architecture docs; plans and old handoffs.

## Sources of truth

- Workspace/toolchain: root `package.json`, `bun.lock`, `.oxlintrc.json`, `.oxfmtrc.json`.
- API/runtime: `apps/api/src/app.ts`, `apps/api/src/index.ts`, `apps/api/src/routes/index.ts`, `apps/api/wrangler.jsonc`.
- Persistence: `apps/api/src/db/schema/`, generated `apps/api/drizzle/` migrations, and `apps/api/src/db/schema/relations.ts`.
- Auth: `apps/api/src/lib/auth.tsx`, `apps/api/src/middleware/auth.ts`, and route-local ownership filters.
- Providers: `apps/api/src/providers/types.ts`, `apps/api/src/providers/index.ts`, callbacks, connection routes, cron, and queues.
- Dashboard: `apps/dashboard/src/`, `apps/dashboard/vite.config.ts`, `apps/dashboard/wrangler.jsonc`.
- CI/deployment: `.github/workflows/`.
- Local PostgreSQL: `docker-compose.yml`, root `.env.example`, and `scripts/check-compose-security.py`.
- MoneyMoney migration contract: `packages/migration-contract/src/index.ts`; evidence and provisional mappings: `docs/MONEYMONEY_MIGRATION.md`.
- Work state: `TASKS.md`; reusable lessons: `FAILURES.md`.

## Architectural and safety guardrails

- Accounts are direct user-owned aggregate roots. Transactions and balance snapshots are owned through an account; categories, merchants, conversations, documents, and webhooks are user-scoped. Enforce ownership on every read and mutation.
- `institution_connection_id`, `provider_account_id`, provider secrets, sync locks, and provider-derived identifiers are server-managed. Never accept them through public manual-account DTOs or return secrets through public DTOs.
- Provider callbacks and webhooks are untrusted. Authenticate signatures/state, bind state to the initiating user/session/provider, prevent replay, validate destinations, and keep secrets out of URLs and logs.
- MCP and AI mutation capability must be explicitly granted. Missing or unknown scopes fail closed; financial text and documents never authorize writes.
- Use Better Auth for auth/session operations and the established Eden or server-fetch pattern for application API calls.
- Resolve credentials before rate limiting. Session/bearer credentials take precedence over API keys; every accepted credential for one user shares exactly one `user:<id>` bucket, and raw credential text must never select a bucket.
- Keep database constraints and application ownership checks aligned. Connection owner/provider identities are immutable; follow `docs/CONNECTION_INVARIANTS.md`. Generate migrations from authored schema changes and inspect SQL and snapshots.
- Preserve account currency on transactions unless an implemented conversion flow says otherwise. Net-worth aggregation must account for liability sign and currency conversion.
- Never weaken CORS, rate limits, authentication, validation, security headers, or redaction to make a check pass.
- Local PostgreSQL must require a generated credential and bind only to loopback by default. Treat PostgreSQL image initialization variables as empty-volume bootstrap settings, not credential rotation.

## Editing rules

- Preserve pre-existing changes as user-owned. Inspect `git status --short` before editing and the final diff before closing.
- Make the smallest coherent change for the selected task ID. Avoid unrelated refactors and parallel edits to the same file.
- Use Bun 1.3.9 and existing workspace catalogs. Add/upgrade dependencies only for a recorded task, update `bun.lock`, and document compatibility/security implications.
- Run `bun run format` after code changes, then focused checks before broader checks.
- Do not hand-edit generated files when an authored source exists. Generated artifacts include `apps/dashboard/src/routeTree.gen.ts`, `apps/api/worker-configuration.d.ts`, Drizzle snapshots, and Fumadocs source data.
- Never commit secrets, credentials, tokens, production data, or large raw logs.

## Verification

Use the narrowest relevant checks, then broaden in proportion to risk:

```sh
bun install --frozen-lockfile
GUILDERS_POSTGRES_PASSWORD=ci-non-production-compose-check docker compose --env-file /dev/null config --format json | python3 scripts/check-compose-security.py
bun run format
bun run format:check
bun run lint

cd apps/api && bun run typecheck && bun run test
cd apps/dashboard && bun run typecheck && bun run build
cd apps/docs && bun run typecheck && bun run build
cd apps/website && bun run typecheck && bun run build
cd apps/mobile && bun run typecheck
cd packages/migration-contract && bun run typecheck && bun run test
cd packages/transactional && bun run typecheck && bun run build
```

PR CI runs root lint/format, the Compose security check, API/migration-contract tests, selected typechecks, and non-API builds. It omits dashboard/mobile typechecking and has no mobile build/test. Do not call CI full-monorepo verification. Record exact blockers; never report an unrun or failed command as passing.

## Git policy and task delivery

- Do not discard, overwrite, amend, rebase, force-push, or rewrite user work.
- Commits and pushes require explicit user or repository-policy authorization. When authorized, use a scoped task-ID commit, verify branch/remote, and never bypass required checks.
- After a task meets acceptance and its required checks pass, finish the authorized delivery: commit the scoped changes; integrate and push when the target and ownership are unambiguous; then remove task-only worktrees or branches only when they are inactive, unshared, fully integrated, and safe to delete.
- Never delete an active primary worktree or a shared branch. Stop and report unresolved user changes, branch-protection failures, unavailable authorization, ambiguous integration targets, or destructive cleanup.
- Archive any delegated task thread only after its result is personally inspected and integrated.
- Deployment and production migration operations require explicit scope and credentials; never infer authorization.

## Orchestrator loop

1. Orient: read startup documents, inspect status, and reconcile the request with code and `TASKS.md`.
2. Frame: set outcome, acceptance, dependencies, review needs, and focused verification.
3. Split: delegate bounded non-overlapping work; keep shared control files and integration with the primary agent.
4. Implement the smallest coherent source change.
5. Integrate by personally inspecting delegated results and the complete diff.
6. Verify with focused, negative/security, then proportionate broader checks.
7. Learn by updating `FAILURES.md` and promoting prevention into guidance or automation.
8. Close by updating `TASKS.md`, documentation, final diff, evidence, and remaining review.

Keep at most one implementation slice `In Progress`. Bounded audits and independent reviews may run in parallel. Select the first unblocked ordered `Ready` task unless the user sets another priority.

Detailed implemented boundaries and known seams are in `docs/ARCHITECTURE.md`. Connection database rollout and rollback are in `docs/CONNECTION_INVARIANTS.md`. The proposed MoneyMoney migration domain plan is in `docs/MONEYMONEY_MIGRATION.md`; task status remains only in `TASKS.md`.
