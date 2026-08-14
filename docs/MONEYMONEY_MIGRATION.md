# MoneyMoney Migration Roadmap

> [!IMPORTANT]
> This is a proposed product roadmap and detailed domain guide. `TASKS.md` is the sole authority for task state, priority order, dependencies, verification evidence, and review status.

## Project goal: MoneyMoney migration

Make it as easy as possible for a MoneyMoney user to self-host Guilders and migrate their
financial history without manually recreating accounts, categories, or transactions.

The preferred experience is:

1. Start a complete Guilders installation with one documented self-hosting workflow.
2. Run a small migration helper on the Mac where MoneyMoney is installed.
3. Let the helper export the supported MoneyMoney data through its AppleScript/property-list
   interface and create a portable migration bundle locally.
4. Upload that bundle in a guided Guilders import wizard, review the proposed mappings, and
   import it.
5. See a reconciliation report that confirms balances and record counts and clearly lists any
   data that could not be migrated.

The migration must be private, resumable, safe to retry, and usable without editing scripts or
the database. A CSV-based import is the fallback for users who cannot run the helper. Directly
reading or modifying MoneyMoney's private database is out of scope unless it becomes an
officially supported interface.

### Definition of done

- A new user can deploy the API, dashboard, and PostgreSQL with persistent storage by following
  one self-hosting guide and without changing application source code.
- The normal migration path transfers every supported account, current balance, transaction,
  transaction-to-account association, category hierarchy, and transaction category assignment.
- Optional MoneyMoney fields such as notes, tags, counterparties, securities, and statement
  documents are either migrated or named in the final gap report with a reason.
- Before writing data, Guilders shows the detected records, field mappings, warnings, and the
  expected post-import account balances.
- Re-importing the same bundle does not duplicate data. A failed import does not leave an
  unexplained partial migration, and the user can roll back a completed import batch.
- The result report compares source and destination account counts, transaction counts, category
  counts, currencies, date ranges, and balances.
- Migration data goes only from the user's Mac to the Guilders instance they select; temporary
  files and retention behavior are documented.
- Automated tests cover representative MoneyMoney exports, locale variations, duplicate imports,
  malformed input, interrupted imports, and reconciliation.

## MM-001 contract status (provisional)

The transport-neutral contract is implemented in
`packages/migration-contract/src/index.ts`. It is shared deliberately so the future macOS
export helper and API importer use the same validation and checksum code. This does **not** mean
that a MoneyMoney import exists.

### Evidence boundary

The [official AppleScript documentation](https://moneymoney.app/applescript/) confirms XML
property-list exports for transactions, accounts, categories, and portfolios. It also documents
transaction IDs, category IDs, and a transaction example containing `booked`, `bookingDate`,
`name`, `amount`, and `currency`. The page says the complete AppleScript dictionary is
available only through Script Editor with MoneyMoney installed.

The separate [official Export API](https://moneymoney.app/api/export/) documents the fields
passed to Lua transaction-export extensions. It lists account identity/balance fields and a
larger transaction shape, including booking/value dates, bank references, pending state,
checkmark, category, comment, and transaction ID. That extension interface is useful evidence,
but its structures must not be assumed to be identical to the AppleScript property lists.
Installation-derived dictionaries and anonymized property lists remain required.

| Domain                   | Official evidence                                                                        | Bundle v1                                                                                                                                              | Guilders target                                             | Status                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Accounts                 | Account plist export exists; exact plist keys are unpublished                            | Source ID/origin, name, currency, balance/date, raw type, archived, notes, proposed type/subtype, source fields                                        | Account name/currency/value/type/subtype/notes              | Provisional; stable ID, signs, types, archived state, and exact keys require fixtures        |
| Categories               | Category plist export and category IDs exist                                             | Source ID/origin, name, parent source ID, source fields                                                                                                | Category name/parent                                        | Provisional; hierarchy and classification semantics require fixtures                         |
| Transactions             | Transaction plist export and internal ID exist; core and extension fields are documented | Source ID/origin, account/category references, decimal amount, currency, booking/value instants, booked, name/purpose/comment/checkmark, source fields | Account, amount, currency, timestamp, description, category | Core envelope implemented; stability, signs, time semantics, and exact keys require fixtures |
| Portfolio                | Portfolio plist export exists                                                            | Source ID/origin, account reference, quantity, currency/value/date, ISIN/WKN/ticker, source fields                                                     | Possible brokerage/stock account fields                     | Unsupported for import until the plist shape and product model are approved                  |
| Transfers                | No relationship shape verified                                                           | No automatic relationship; source fields can preserve evidence                                                                                         | No transfer relation                                        | Unsupported                                                                                  |
| Splits                   | No export shape verified                                                                 | No split relation                                                                                                                                      | No split model                                              | Unsupported                                                                                  |
| Pending records          | `booked` is documented                                                                   | `booked: false` is preserved                                                                                                                           | No transaction status                                       | Preserved but unsupported for import                                                         |
| Archived/closed accounts | Not verified                                                                             | Nullable `archived` evidence                                                                                                                           | No archived account state                                   | Preserved but unsupported for import                                                         |
| Statements/documents     | No supported AppleScript export identified                                               | Not in v1                                                                                                                                              | R2-backed documents                                         | Unsupported; private database access remains out of scope                                    |
| Unknown fields           | Exact plist schemas are incomplete                                                       | Strict record schema plus explicit JSON `source_fields`                                                                                                | No generic source metadata                                  | Retention needs privacy and size limits before import                                        |

The two checked-in `en-US` and `de-DE` fixtures are synthetic contract fixtures. They contain no
real financial data and prove locale metadata, offset timestamps, hierarchy, pending-state
preservation, portfolio representation, and validation behavior. They are **not** anonymized
MoneyMoney exports and provide no evidence about real property-list field names or locale
behavior.

### Bundle v1

A bundle is one UTF-8 JSON document with:

- `manifest.format = "guilders.moneymoney-migration"`, `version = 1`, a bundle UUID, creation
  instant, and MoneyMoney application/version, locale, timezone, and source-instance metadata;
- exactly four data sections: `accounts`, `categories`, `transactions`, and `portfolio`;
- one manifest entry per section containing its record count and lowercase SHA-256 digest;
- a content SHA-256 digest covering the manifest metadata (except that digest itself), section
  declarations, and all normalized data; and
- strict normalized records with source relationships expressed only through `*_source_id`.

Each section digest covers its array serialized with deterministic key ordering. The content
digest binds source-instance identity, bundle/version metadata, every section declaration, and
all data using the same canonical serialization. Formatting and object-key order therefore do
not change either digest. These checksums detect accidental corruption throughout the bundle;
they do not authenticate the exporter or make the bundle trustworthy. A future API must enforce
a request-size limit before JSON parsing and must validate the entire bundle before any write.

The validator rejects unsupported versions, malformed decimals/dates/currencies, unknown record
properties, missing/duplicate manifest sections, count/hash mismatches, duplicate source IDs,
dangling account/category references, and category cycles. Decimal amounts and balances are
base-10 strings so JavaScript floating-point conversion cannot silently change them.

### Identity and mapping invariants

- Migration identity is the tuple `(user, source_instance_id, entity_kind, source_id)`.
  `bundle_id` identifies an export attempt, not a source record.
- `source_id_origin` distinguishes a MoneyMoney-provided ID from a deterministic derived ID.
  A `derived_sha256` ID must be a lowercase 64-hex digest; its exact derivation and the
  derivation/persistence of `source_instance_id` remain provisional pending live validation.
- Migration IDs must use a future dedicated migration table. They must never populate
  `provider_account_id`, `provider_transaction_id`, or `institution_connection_id`.
- Currency uses uppercase three-letter syntax, remains per record, and is never converted
  implicitly. The importer must verify membership in Guilders' authoritative currency table;
  transaction currency must match its mapped account or require review.
- Source amount and balance signs are preserved. Liability normalization must wait for verified
  MoneyMoney signs and an approved account-type mapping.
- Dates are normalized to RFC 3339 instants with an offset while source locale and timezone are
  retained. Booking and value dates remain distinct in the bundle even though Guilders currently
  has one transaction timestamp.
- Names longer than Guilders limits, unknown account types, category collisions, pending records,
  transfers, splits, archived records, and portfolio positions require preview warnings or a
  product-approved mapping. They must not be silently truncated, guessed, or dropped.
- MoneyMoney transaction `name` is not automatically a Guilders merchant; its meaning must be
  verified first.

### Known Guilders import seams

Guilders has no import-batch/source-ID persistence yet. Public transaction creation also changes
the current account value, so MM-004 must not import a current balance and then replay history
through the ordinary CRUD route or it will double-count. A dedicated import path must insert
history and set/reconcile the final balance deliberately.

Guilders also lacks pending status, separate booking/value dates, transfer/split relationships,
archived-account state, generic source metadata, and a securities holding model. Category names
are unique per user without hierarchy in the uniqueness key, so same-named source categories in
different branches need an explicit collision policy.

### Required human evidence before MM-001 can close

Using an authorized MoneyMoney installation, capture the complete AppleScript dictionary and
privacy-reviewed, anonymized account/category/transaction/portfolio plists for at least `de-DE`
and `en-US`. Record the MoneyMoney/macOS version, locale, timezone, export command, and expected
normalization. Validate:

- exact keys, types, nesting, optional fields, and identifier stability across re-export, rename,
  application upgrade, and database restore/copy;
- decimal precision, currency codes, amount/balance/liability signs, NSDate/timezone/DST behavior,
  and booked versus pending transitions;
- account/category hierarchy, category classification, transfers, splits, archived accounts,
  comments/tags/counterparties/checkmarks, and portfolio identifiers/quantities/valuation; and
- whether raw source fields or identifiers contain personal data, how source-instance identity is
  derived, and whether extras may be retained.

Product review must decide pending, transfer, split, category-collision, account-type/liability,
archived-account, portfolio, and raw-field-retention policies. Until those checks and decisions
are complete, the contract remains provisional and dependent implementation must not claim full
fidelity.

## Proposed work

### P0 — Required for the first usable migration

#### MM-001 — Define and test the migration data contract

- Inventory MoneyMoney's supported AppleScript exports for accounts, categories, transactions,
  and portfolios using anonymized fixtures.
- Record all source fields, types, identifiers, locale/date/decimal behavior, and differences
  between booked and pending transactions.
- Define a versioned, documented Guilders migration-bundle schema with a manifest and checksums.
- Define mappings for account type/subtype, currency, signs, timestamps, hierarchical categories,
  transfers, split transactions, archived/closed accounts, and unknown values.
- Decide which MoneyMoney source identifiers Guilders stores so imports can be deduplicated and
  audited without confusing them with live provider connections.
- Produce an explicit supported/unsupported field matrix before implementation begins.

#### MM-002 — Finish a production-ready, one-workflow self-host installation

- Extend the container setup beyond the development PostgreSQL service so it runs the Guilders
  API and dashboard with health checks, persistent volumes, and automatic database migrations.
- Provide a safe environment template, generated-secret instructions, first-user setup, and a
  documented URL/TLS or reverse-proxy configuration.
- Document start, upgrade, backup, restore, and rollback procedures, including the database and
  any imported statement/document storage.
- Add a smoke test that proves a fresh installation can sign in and create/read an account and a
  transaction before a migration starts.

#### MM-003 — Build the one-command MoneyMoney export helper for macOS

- Export accounts, category hierarchy, and the complete transaction history through MoneyMoney's
  supported AppleScript/property-list interface.
- Prefer stable MoneyMoney IDs over names; preserve source IDs, account membership, currency,
  dates, amounts, category assignment, notes, and other exposed metadata.
- Detect MoneyMoney availability and permissions, show plain-language recovery instructions,
  redact secrets from logs, and never modify MoneyMoney.
- Validate and summarize the export, then create a versioned migration bundle with checksums.
- Offer an interactive command that can upload directly to a chosen Guilders URL or save the
  bundle for later upload.
- Sign/notarize or publish reproducible installation instructions so the helper is easy and safe
  to run on macOS.

#### MM-004 — Add a transactional, idempotent migration API

- Accept the versioned bundle, validate its schema and checksums, enforce ownership, and reject
  unsupported versions without writing data.
- Parse and normalize records into a preview model before import.
- Import records in dependency order: categories, accounts, then transactions and related data.
- Store an import batch, source identifiers, per-record outcome, and mapping decisions so retries
  update/skip the same records instead of creating duplicates.
- Support large histories with progress reporting, bounded memory, resumability, and useful
  record-level errors.
- Make failed writes atomic where practical and add an import-batch rollback that removes only
  records created by that batch.

#### MM-005 — Add a guided MoneyMoney import wizard to the dashboard

- Put **Import from MoneyMoney** in onboarding and Settings/Data Import.
- Explain how to install/run the helper or upload a previously generated bundle.
- Show a preview with detected accounts, currencies, balances, categories, transaction date
  ranges/counts, duplicate decisions, and unsupported fields.
- Let users correct account type/subtype and ambiguous category/transfer mappings before import.
- Display upload/import progress, make interruption recovery obvious, and link every warning to a
  concrete action.
- Finish with a downloadable migration and reconciliation report.

#### MM-006 — Reconcile the import and prevent silent data loss

- Compare MoneyMoney source totals with Guilders results per account and currency; do not combine
  currencies while validating balances.
- Compare account/category/transaction counts, earliest/latest dates, uncategorized records,
  skipped duplicates, pending records, and unsupported records.
- Distinguish expected differences from errors and block a “successful” status when unexplained
  discrepancies remain.
- Add a read-only dry run and require a confirmation containing the import summary before commit.

#### MM-007 — Add end-to-end migration tests and release gates

- Maintain small, anonymized fixtures for multiple currencies, German and English locales,
  hierarchy, transfers, split/pending transactions, investments, and closed accounts.
- Test clean import, dry run, retry, duplicate detection, malformed bundles, checksum failures,
  cancellation, interrupted resume, rollback, and reconciliation mismatches.
- Run a full test from a fresh self-host install through dashboard verification.
- Treat unexplained loss, duplication, sign reversal, wrong account assignment, or currency
  conversion as release blockers.

### P1 — Required to cover more users and more MoneyMoney data

#### MM-008 — Add a MoneyMoney CSV fallback importer

- Accept MoneyMoney's standard CSV export and handle delimiter, quoting, encoding, translated
  headers, decimal separators, time zones, and date formats.
- Provide automatic column detection plus a reusable manual mapping screen.
- Require an account column or an explicit destination account selection; never silently merge
  transactions from different accounts.
- Reuse the same preview, deduplication, rollback, and reconciliation pipeline as migration
  bundles.
- Document which category/account metadata is unavailable in CSV and recommend the helper when
  full fidelity is desired.

#### MM-009 — Preserve transaction details beyond the core schema

- Based on the MM-001 field matrix, add safe storage/mapping for notes, tags, counterparties,
  checkmarks, booking/value dates, original descriptions, bank metadata, and source status.
- Preserve unfamiliar fields in source metadata so future Guilders versions can recover them
  without requiring another MoneyMoney export.
- Add UI affordances only where the imported information is useful and understandable.

#### MM-010 — Migrate investment accounts and securities portfolios

- Map MoneyMoney portfolio exports to Guilders brokerage accounts and holdings without treating
  current market value as ordinary cash transactions.
- Preserve identifiers such as ISIN/WKN/ticker when available, quantities, cost information,
  quote currency, valuation date, and cash subaccounts.
- Reconcile quantities and valuations separately from cash-account transaction balances and
  report unsupported investment history explicitly.

#### MM-011 — Migrate statement documents when exportable

- Investigate a user-authorized export from MoneyMoney's Statements folder without reading the
  private transaction database.
- Match documents to accounts/transactions only when the match is deterministic; otherwise place
  them in an unassigned review queue.
- Preserve filenames, dates, MIME types, and checksums, and include document storage in the
  self-host backup/restore guide.

### P2 — Convenience and long-term transition

#### MM-012 — Support incremental imports during a transition period

- Allow a user to export/import only transactions newer than the last successful migration while
  retaining duplicate safety.
- Surface changed source records and require confirmation before overwriting a user edit made in
  Guilders.
- Make clear that this is a migration bridge, not a permanent MoneyMoney sync provider.

#### MM-013 — Publish a migration guide and troubleshooting runbook

- Provide a short happy-path guide with screenshots for MoneyMoney export, Guilders self-hosting,
  preview, import, reconciliation, rollback, and final backup.
- Cover common macOS automation permissions, large files, locale issues, mismatched balances,
  duplicate warnings, unsupported data, and how to collect privacy-safe diagnostics.
- Include a printable final checklist for verifying the migration before retiring MoneyMoney.

#### MM-014 — Collect privacy-safe migration quality metrics (opt-in only)

- Keep detailed diagnostics locally by default.
- If explicitly enabled, collect only bundle version, app versions, duration, anonymous record
  counts, and categorized error codes—never financial values, descriptions, names, account
  identifiers, or documents.
- Use results to prioritize mapper fixes and publish known limitations.

## Recommended execution order

1. MM-001 defines the contract and fidelity target.
2. MM-002 can proceed alongside MM-003 once the contract is stable.
3. MM-004 implements the shared preview/import engine.
4. MM-005 and MM-006 turn that engine into a safe user journey.
5. MM-007 gates the first migration release.
6. MM-008 through MM-011 close format and data-fidelity gaps.
7. MM-012 through MM-014 improve transition convenience, supportability, and maintenance.
