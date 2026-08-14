# Connection ownership invariants

This is the production audit, rollout, and rollback guide for the implemented SEC-017 database constraints. Application ownership checks remain mandatory defense in depth; these constraints protect against a defective or bypassed application writer.

## Implemented model

`institution_connection` stores immutable `user_id` and `provider_id` identity shadows. They are not independent business data: they must equal the owner and provider of the referenced `provider_connection`, while the provider must also equal the referenced `institution` provider.

PostgreSQL enforces:

```text
institution_connection(institution_id, provider_id)
  -> institution(id, provider_id)

institution_connection(provider_connection_id, user_id, provider_id)
  -> provider_connection(id, user_id, provider_id)

account(institution_connection_id, user_id)
  -> institution_connection(id, user_id)
```

The account relationship uses ordinary PostgreSQL `MATCH SIMPLE` behavior, so a manual account with a null `institution_connection_id` remains valid. Referenced identity columns are immutable: the composite constraints use `ON UPDATE NO ACTION`, and a trigger rejects direct institution-connection identity changes. `ON DELETE CASCADE` retains the established cleanup behavior for linked accounts.

Teller, EnableBanking, and SnapTrade writers dual-write the exact authenticated/event user and resolved provider. The insert trigger independently resolves the provider connection and institution, rejects disagreement, and fills omitted shadows for the old Worker during the migration-before-deploy window. Public account and institution-connection DTOs explicitly omit the shadow `user_id`; public response types must never be widened to the database row type.

## Preflight

Run the checked-in read-only report from a restricted operator environment. Its output contains internal row identifiers, but omits user IDs; it still must not be posted to public logs or issue trackers.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1   -f apps/api/scripts/preflight-connection-invariants.sql
```

A safe result has no rows and exits zero. Any row produces a nonzero exit after the full report. Stop: do not guess ownership, reassign accounts, or edit the migration to skip the row. Investigate each connection against provider records and user-owned accounts, agree on a correction with the data owner, correct it separately, and rerun the report.

The migration repeats the preflight after acquiring its first schema lock. A mismatch aborts the transactional production migration, including both new columns.

## Production rollout

Production execution is human-authorized work. Before approval:

1. Confirm the SEC-003 application ownership checks are already deployed.
2. Run the preflight against a recent production snapshot and production itself; retain restricted zero-row evidence.
3. Take a database backup and prove the selected restore procedure in a disposable environment.
4. Measure `institution_connection`, `institution`, `provider_connection`, and `account`; agree on a maintenance window and lock budget.
5. Exercise the exact migration and current Worker in staging, including connect, reconnect, provider refresh, SnapTrade connection creation, sync, account deletion, and provider-connection deletion.

The normal API workflow runs every pending migration in one transaction before deploying the Worker. This migration intentionally uses ordinary unique indexes; `CREATE INDEX CONCURRENTLY` cannot run inside that transaction. Do not claim zero downtime. If observed table size or staging lock time exceeds the approved budget, stop and design a separately reviewed out-of-band concurrent-index stage rather than editing production ad hoc.

After migration commit, the insert trigger keeps the prior Worker compatible if the Worker deployment is delayed or fails. Confirm the Worker deployment, rerun the preflight, inspect constraint validation, and repeat the provider/account smoke tests. Keep the trigger as an implemented identity check unless a later reviewed migration deliberately replaces it.

## Rollback

A preflight or constraint failure automatically rolls back the whole migration. If the migration commits but the Worker deployment fails, prefer leaving the new schema in place: the compatibility trigger supports the previous SEC-003 Worker.

A schema downgrade is a security regression and requires explicit database-owner approval. First deploy the previous SEC-003 application version, which does not write the shadow columns but still performs fail-closed ownership queries. Then, in one reviewed transaction:

1. restore the former ordinary account-to-institution-connection and institution-connection parent foreign keys;
2. drop the three composite foreign keys;
3. drop the compatibility/immutability trigger and function;
4. drop the three supporting composite unique indexes;
5. drop the `user_id` and `provider_id` shadow columns.

Re-run application ownership tests and the preflight before and after any downgrade. Never roll back to code predating SEC-003, automatically repair mismatches, or drop constraints merely to admit a disputed row.
