import fs from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { account } from "../../src/db/schema/accounts";
import { currency } from "../../src/db/schema/currencies";
import { AccountSubtypeEnum, AccountTypeEnum } from "../../src/db/schema/enums";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { createDb } from "../../src/lib/db";
import type { WebhookEvent } from "../../src/queues/types";
import { handleWebhookQueue } from "../../src/queues/webhook-events";
import { resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

async function createConnectionFixture() {
  const owner = await signUpTestUser(uniqueTestEmail("constraint-owner"));
  const foreign = await signUpTestUser(uniqueTestEmail("constraint-foreign"));
  const db = createDb();
  await db.insert(currency).values({ code: "EUR", name: "Euro" }).onConflictDoNothing();
  const [teller, snapTrade] = await db
    .insert(provider)
    .values([
      { name: "Teller", logo_url: "https://example.test/teller.svg" },
      { name: "SnapTrade", logo_url: "https://example.test/snaptrade.svg" },
    ])
    .returning();
  if (!teller || !snapTrade) throw new Error("Expected provider fixtures");

  const [tellerBank, snapTradeBroker] = await db
    .insert(institution)
    .values([
      {
        name: "Teller Bank",
        logo_url: "https://example.test/teller-bank.svg",
        provider_id: teller.id,
        provider_institution_id: "teller-bank",
      },
      {
        name: "SnapTrade Broker",
        logo_url: "https://example.test/snaptrade-broker.svg",
        provider_id: snapTrade.id,
        provider_institution_id: "snaptrade-broker",
      },
    ])
    .returning();
  if (!tellerBank || !snapTradeBroker) throw new Error("Expected institution fixtures");

  const [ownerConnection, foreignConnection] = await db
    .insert(providerConnection)
    .values([
      { provider_id: teller.id, user_id: owner.userId },
      { provider_id: snapTrade.id, user_id: foreign.userId },
    ])
    .returning();
  if (!ownerConnection || !foreignConnection) {
    throw new Error("Expected provider-connection fixtures");
  }

  return {
    db,
    owner,
    foreign,
    teller,
    snapTrade,
    tellerBank,
    snapTradeBroker,
    ownerConnection,
    foreignConnection,
  };
}

async function expectPostgresCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected PostgreSQL error ${code}`);
  } catch (error) {
    let current: unknown = error;
    while (current && typeof current === "object") {
      if ("code" in current && current.code === code) return;
      current = "cause" in current ? current.cause : undefined;
    }
    throw error;
  }
}

function accountValues(userId: string, name: string, institutionConnectionId?: number) {
  return {
    currency: "EUR",
    institution_connection_id: institutionConnectionId,
    name,
    subtype: AccountSubtypeEnum.depository,
    type: AccountTypeEnum.asset,
    user_id: userId,
    value: "100",
  };
}

describe.sequential("SEC-017 connection database invariants", () => {
  beforeEach(async () => {
    await resetTestDb();
  });

  it("derives legacy insert identity and accepts an exact valid chain", async () => {
    const fixture = await createConnectionFixture();
    const [saved] = await fixture.db
      .insert(institutionConnection)
      .values({
        connection_id: "legacy-compatible",
        institution_id: fixture.tellerBank.id,
        provider_connection_id: fixture.ownerConnection.id,
      })
      .returning();

    expect(saved).toMatchObject({
      provider_id: fixture.teller.id,
      user_id: fixture.owner.userId,
    });
    await expect(
      fixture.db
        .insert(account)
        .values(accountValues(fixture.owner.userId, "Valid linked account", saved!.id)),
    ).resolves.toBeDefined();
    await expect(
      fixture.db.insert(account).values(accountValues(fixture.foreign.userId, "Manual account")),
    ).resolves.toBeDefined();
  });

  it("rejects provider, owner, account-link, and identity-update mismatches", async () => {
    const fixture = await createConnectionFixture();

    await expectPostgresCode(
      fixture.db.insert(institutionConnection).values({
        institution_id: fixture.snapTradeBroker.id,
        provider_connection_id: fixture.ownerConnection.id,
      }),
      "23503",
    );

    await expectPostgresCode(
      fixture.db.insert(institutionConnection).values({
        institution_id: fixture.tellerBank.id,
        provider_connection_id: fixture.ownerConnection.id,
        provider_id: fixture.teller.id,
        user_id: fixture.foreign.userId,
      }),
      "23503",
    );

    const [validConnection] = await fixture.db
      .insert(institutionConnection)
      .values({
        institution_id: fixture.tellerBank.id,
        provider_connection_id: fixture.ownerConnection.id,
        provider_id: fixture.teller.id,
        user_id: fixture.owner.userId,
      })
      .returning();
    if (!validConnection) throw new Error("Expected valid institution connection");

    await expectPostgresCode(
      fixture.db
        .insert(account)
        .values(accountValues(fixture.foreign.userId, "Cross-user account", validConnection.id)),
      "23503",
    );

    await expectPostgresCode(
      fixture.db
        .update(institutionConnection)
        .set({ user_id: fixture.foreign.userId })
        .where(eq(institutionConnection.id, validConnection.id)),
      "23514",
    );

    await expectPostgresCode(
      fixture.db
        .update(providerConnection)
        .set({ user_id: fixture.foreign.userId })
        .where(eq(providerConnection.id, fixture.ownerConnection.id)),
      "23503",
    );

    await expectPostgresCode(
      fixture.db
        .update(institution)
        .set({ provider_id: fixture.snapTrade.id })
        .where(eq(institution.id, fixture.tellerBank.id)),
      "23503",
    );
  });

  it("persists SnapTrade queue connections with exact owner and provider shadows", async () => {
    const fixture = await createConnectionFixture();
    const ack = vi.fn();
    const retry = vi.fn();
    const event: WebhookEvent = {
      source: "snaptrade",
      eventType: "CONNECTION_ADDED",
      payload: {
        brokerageAuthorizationId: "snaptrade-authorization",
        brokerageId: "snaptrade-broker",
        userId: fixture.foreign.userId,
      },
    };

    await handleWebhookQueue(
      { messages: [{ body: event, ack, retry }] } as unknown as MessageBatch<WebhookEvent>,
      {} as Env,
    );

    await expect(
      fixture.db.query.institutionConnection.findFirst({
        where: { connection_id: "snaptrade-authorization" },
      }),
    ).resolves.toMatchObject({
      institution_id: fixture.snapTradeBroker.id,
      provider_connection_id: fixture.foreignConnection.id,
      provider_id: fixture.snapTrade.id,
      user_id: fixture.foreign.userId,
    });
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  it("cascades linked rows on connection deletion without deleting manual accounts", async () => {
    const fixture = await createConnectionFixture();
    const [savedConnection] = await fixture.db
      .insert(institutionConnection)
      .values({
        institution_id: fixture.tellerBank.id,
        provider_connection_id: fixture.ownerConnection.id,
        provider_id: fixture.teller.id,
        user_id: fixture.owner.userId,
      })
      .returning();
    if (!savedConnection) throw new Error("Expected valid institution connection");

    const [linked, manual] = await fixture.db
      .insert(account)
      .values([
        accountValues(fixture.owner.userId, "Linked", savedConnection.id),
        accountValues(fixture.owner.userId, "Manual"),
      ])
      .returning({ id: account.id });
    if (!linked || !manual) throw new Error("Expected account fixtures");

    await fixture.db
      .delete(providerConnection)
      .where(eq(providerConnection.id, fixture.ownerConnection.id));

    await expect(
      fixture.db.query.institutionConnection.findFirst({ where: { id: savedConnection.id } }),
    ).resolves.toBeUndefined();
    await expect(
      fixture.db.query.account.findFirst({ where: { id: linked.id } }),
    ).resolves.toBeUndefined();
    await expect(
      fixture.db.query.account.findFirst({ where: { id: manual.id } }),
    ).resolves.toBeDefined();
  });
});

describe("SEC-017 preflight and migration rollback", () => {
  const legacySchema = `
    CREATE TABLE provider_connection (id integer PRIMARY KEY, provider_id integer NOT NULL, user_id varchar(255) NOT NULL);
    CREATE TABLE institution (id integer PRIMARY KEY, provider_id integer NOT NULL);
    CREATE TABLE institution_connection (
      id integer PRIMARY KEY,
      institution_id integer NOT NULL,
      provider_connection_id integer NOT NULL,
      CONSTRAINT "institution_connection_institution_id_institution_id_fkey"
        FOREIGN KEY (institution_id) REFERENCES institution(id) ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "institution_connection_Jy4P5KZYFGDz_fkey"
        FOREIGN KEY (provider_connection_id) REFERENCES provider_connection(id) ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE TABLE account (
      id integer PRIMARY KEY,
      user_id varchar(255) NOT NULL,
      institution_connection_id integer,
      CONSTRAINT "account_ok0j2ud8i0Kr_fkey"
        FOREIGN KEY (institution_connection_id) REFERENCES institution_connection(id) ON DELETE CASCADE ON UPDATE CASCADE
    );
  `;
  const preflightSql = fs.readFileSync(
    new URL("../../scripts/preflight-connection-invariants.sql", import.meta.url),
    "utf8",
  );
  const migrationSql = fs.readFileSync(
    new URL(
      "../../drizzle/20260814200242_sec_017_connection_invariants/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );

  it("reports every legacy violation and exits nonzero", async () => {
    const client = new PGlite();
    await client.exec(legacySchema);
    await client.exec(`
      INSERT INTO provider_connection VALUES (10, 1, 'owner'), (20, 2, 'foreign');
      INSERT INTO institution VALUES (100, 1), (200, 2);
      INSERT INTO institution_connection VALUES (1000, 200, 10), (2000, 100, 10);
      INSERT INTO account VALUES (5000, 'foreign', 2000);
    `);

    const reportSql = preflightSql.split("\n\nDO $$")[0]!;
    const report = await client.exec(reportSql);
    const rows = report.at(-1)?.rows as Array<{ violation: string }>;
    expect(rows.map((row) => row.violation).toSorted()).toEqual([
      "account_owner_mismatch",
      "institution_provider_mismatch",
    ]);
    await expect(client.exec(preflightSql)).rejects.toThrow("SEC-017 preflight failed");
    await client.close();
  });

  it("backfills clean legacy rows and preserves the previous writer insert shape", async () => {
    const client = new PGlite();
    await client.exec(legacySchema);
    await client.exec(`
      INSERT INTO provider_connection VALUES (10, 1, 'owner');
      INSERT INTO institution VALUES (100, 1);
      INSERT INTO institution_connection VALUES (1000, 100, 10);
      INSERT INTO account VALUES (5000, 'owner', 1000);
    `);
    const statements = migrationSql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);

    await client.transaction(async (transaction) => {
      for (const statement of statements) await transaction.exec(statement);
    });

    const backfilled = await client.query<{ provider_id: number; user_id: string }>(
      "SELECT provider_id, user_id FROM institution_connection WHERE id = 1000",
    );
    expect(backfilled.rows).toEqual([{ provider_id: 1, user_id: "owner" }]);

    await client.exec(
      "INSERT INTO institution_connection (id, institution_id, provider_connection_id) VALUES (2000, 100, 10)",
    );
    const legacyInsert = await client.query<{ provider_id: number; user_id: string }>(
      "SELECT provider_id, user_id FROM institution_connection WHERE id = 2000",
    );
    expect(legacyInsert.rows).toEqual([{ provider_id: 1, user_id: "owner" }]);
    await expect(
      client.exec(
        "INSERT INTO account (id, user_id, institution_connection_id) VALUES (6000, 'foreign', 2000)",
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await client.close();
  });

  it("rolls back shadow columns when migration preflight fails", async () => {
    const client = new PGlite();
    await client.exec(legacySchema);
    await client.exec(`
      INSERT INTO provider_connection VALUES (10, 1, 'owner');
      INSERT INTO institution VALUES (200, 2);
      INSERT INTO institution_connection VALUES (1000, 200, 10);
    `);
    const statements = migrationSql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);

    await expect(
      client.transaction(async (transaction) => {
        for (const statement of statements) await transaction.exec(statement);
      }),
    ).rejects.toThrow("SEC-017 preflight failed");

    const columns = await client.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'institution_connection'
      ORDER BY column_name
    `);
    expect(columns.rows.map((row) => row.column_name)).not.toContain("provider_id");
    expect(columns.rows.map((row) => row.column_name)).not.toContain("user_id");
    await client.close();
  });
});
