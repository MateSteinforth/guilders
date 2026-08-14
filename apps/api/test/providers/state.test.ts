import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { session } from "../../src/db/schema/auth";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerAuthorizationAttempt } from "../../src/db/schema/provider-authorization-attempts";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { createDb } from "../../src/lib/db";
import {
  consumeProviderAuthorizationState,
  createProviderAuthorizationState,
  PROVIDER_AUTHORIZATION_STATE_TTL_MS,
} from "../../src/providers/state";
import { resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

const STATE_SECRET = "provider-state-test-secret";

type Fixture = Awaited<ReturnType<typeof createFixture>>;

function decodeClaims(token: string): { v: number; jti: string; iat: number; exp: number } {
  const [payload] = token.split(".");
  if (!payload) throw new Error("State token has no payload");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

async function signClaims(claims: Record<string, unknown>): Promise<string> {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(STATE_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${Buffer.from(signature).toString("hex")}`;
}

async function sessionIdForToken(token: string): Promise<string> {
  const row = await createDb().query.session.findFirst({ where: { token } });
  if (!row) throw new Error("Expected test session");
  return row.id;
}

async function createFixture() {
  const owner = await signUpTestUser(uniqueTestEmail("state-owner"));
  const foreign = await signUpTestUser(uniqueTestEmail("state-foreign"));
  const ownerSessionId = await sessionIdForToken(owner.token);
  const foreignSessionId = await sessionIdForToken(foreign.token);
  const db = createDb();

  const [teller, enableBanking] = await db
    .insert(provider)
    .values([
      { name: "Teller", logo_url: "https://example.test/teller.svg" },
      { name: "EnableBanking", logo_url: "https://example.test/enablebanking.svg" },
    ])
    .returning();

  if (!teller || !enableBanking) throw new Error("Expected provider fixtures");

  const [tellerInstitution, enableBankingInstitution] = await db
    .insert(institution)
    .values([
      {
        name: "Teller Bank",
        logo_url: "https://example.test/teller-bank.svg",
        provider_id: teller.id,
        provider_institution_id: "teller-bank",
      },
      {
        name: "EnableBanking Bank",
        logo_url: "https://example.test/enablebanking-bank.svg",
        provider_id: enableBanking.id,
        provider_institution_id: "enablebanking-bank",
      },
    ])
    .returning();

  if (!tellerInstitution || !enableBankingInstitution) {
    throw new Error("Expected institution fixtures");
  }

  const [ownerProviderConnection, foreignProviderConnection] = await db
    .insert(providerConnection)
    .values([
      { provider_id: teller.id, user_id: owner.userId, secret: "owner-secret" },
      { provider_id: teller.id, user_id: foreign.userId, secret: "foreign-secret" },
    ])
    .returning();

  if (!ownerProviderConnection || !foreignProviderConnection) {
    throw new Error("Expected provider-connection fixtures");
  }

  const [ownerTarget, foreignTarget] = await db
    .insert(institutionConnection)
    .values([
      {
        connection_id: "owner-enrollment",
        institution_id: tellerInstitution.id,
        provider_connection_id: ownerProviderConnection.id,
      },
      {
        connection_id: "foreign-enrollment",
        institution_id: tellerInstitution.id,
        provider_connection_id: foreignProviderConnection.id,
      },
    ])
    .returning();

  if (!ownerTarget || !foreignTarget) throw new Error("Expected connection fixtures");

  return {
    owner,
    foreign,
    ownerSessionId,
    foreignSessionId,
    teller,
    enableBanking,
    tellerInstitution,
    enableBankingInstitution,
    ownerTarget,
    foreignTarget,
  };
}

function connectInput(fixture: Fixture) {
  return {
    providerId: fixture.teller.id,
    providerName: "Teller" as const,
    operation: "connect" as const,
    userId: fixture.owner.userId,
    institutionId: fixture.tellerInstitution.id,
    sessionId: fixture.ownerSessionId,
  };
}

describe("provider authorization state", () => {
  beforeEach(async () => {
    await resetTestDb();
  });

  it("uses opaque short-lived claims and consumes an attempt exactly once", async () => {
    const fixture = await createFixture();
    const token = await createProviderAuthorizationState(connectInput(fixture), STATE_SECRET);
    const claims = decodeClaims(token);

    expect(Object.keys(claims).toSorted()).toEqual(["exp", "iat", "jti", "v"]);
    expect(claims.v).toBe(1);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(PROVIDER_AUTHORIZATION_STATE_TTL_MS);
    expect(token).not.toContain(fixture.owner.userId);
    expect(token).not.toContain(fixture.ownerSessionId);
    expect(token).not.toContain("Teller");

    const consumed = await consumeProviderAuthorizationState(token, STATE_SECRET, {
      providerName: "Teller",
      userId: fixture.owner.userId,
      sessionId: fixture.ownerSessionId,
    });
    expect(consumed).toMatchObject({
      jti: claims.jti,
      provider_id: fixture.teller.id,
      operation: "connect",
      user_id: fixture.owner.userId,
      institution_id: fixture.tellerInstitution.id,
      session_id: fixture.ownerSessionId,
      institution_connection_id: null,
    });

    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "Teller",
        userId: fixture.owner.userId,
        sessionId: fixture.ownerSessionId,
      }),
    ).resolves.toBeNull();
  });

  it("allows only one concurrent consumer", async () => {
    const fixture = await createFixture();
    const token = await createProviderAuthorizationState(connectInput(fixture), STATE_SECRET);
    const expected = {
      providerName: "Teller" as const,
      userId: fixture.owner.userId,
      sessionId: fixture.ownerSessionId,
    };

    const results = await Promise.all([
      consumeProviderAuthorizationState(token, STATE_SECRET, expected),
      consumeProviderAuthorizationState(token, STATE_SECRET, expected),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("rejects tampering, unknown attempts, future issue times, and excessive lifetimes", async () => {
    const fixture = await createFixture();
    const token = await createProviderAuthorizationState(connectInput(fixture), STATE_SECRET);
    const claims = decodeClaims(token);
    const expected = {
      providerName: "Teller" as const,
      userId: fixture.owner.userId,
      sessionId: fixture.ownerSessionId,
    };

    const [payload, signature] = token.split(".");
    const tampered = `${payload?.slice(0, -1)}A.${signature}`;
    await expect(
      consumeProviderAuthorizationState(tampered, STATE_SECRET, expected),
    ).resolves.toBeNull();

    await createDb()
      .delete(providerAuthorizationAttempt)
      .where(eq(providerAuthorizationAttempt.jti, claims.jti));
    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, expected),
    ).resolves.toBeNull();

    const now = Date.now();
    const future = await signClaims({
      ...claims,
      iat: now + 60_000,
      exp: now + 60_000 + PROVIDER_AUTHORIZATION_STATE_TTL_MS,
    });
    await expect(
      consumeProviderAuthorizationState(future, STATE_SECRET, expected),
    ).resolves.toBeNull();

    const overlong = await signClaims({
      ...claims,
      iat: now,
      exp: now + PROVIDER_AUTHORIZATION_STATE_TTL_MS + 1,
    });
    await expect(
      consumeProviderAuthorizationState(overlong, STATE_SECRET, expected),
    ).resolves.toBeNull();
  });

  it("rejects expired attempts and revoked sessions", async () => {
    const fixture = await createFixture();
    const oldNow = new Date(Date.now() - PROVIDER_AUTHORIZATION_STATE_TTL_MS - 1);
    const expiredToken = await createProviderAuthorizationState(
      connectInput(fixture),
      STATE_SECRET,
      { now: oldNow },
    );
    const expected = {
      providerName: "Teller" as const,
      userId: fixture.owner.userId,
      sessionId: fixture.ownerSessionId,
    };
    await expect(
      consumeProviderAuthorizationState(expiredToken, STATE_SECRET, expected),
    ).resolves.toBeNull();

    const currentToken = await createProviderAuthorizationState(
      connectInput(fixture),
      STATE_SECRET,
    );
    await createDb().delete(session).where(eq(session.id, fixture.ownerSessionId));
    await expect(
      consumeProviderAuthorizationState(currentToken, STATE_SECRET, expected),
    ).resolves.toBeNull();
  });

  it("rejects provider, user, and same-user session misbinding without consuming", async () => {
    const fixture = await createFixture();
    const token = await createProviderAuthorizationState(connectInput(fixture), STATE_SECRET);
    const alternateSessionId = crypto.randomUUID();
    await createDb()
      .insert(session)
      .values({
        id: alternateSessionId,
        token: crypto.randomUUID(),
        userId: fixture.owner.userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "EnableBanking",
        userId: fixture.owner.userId,
        sessionId: fixture.ownerSessionId,
      }),
    ).resolves.toBeNull();
    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "Teller",
        userId: fixture.foreign.userId,
        sessionId: fixture.foreignSessionId,
      }),
    ).resolves.toBeNull();
    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "Teller",
        userId: fixture.owner.userId,
        sessionId: alternateSessionId,
      }),
    ).resolves.toBeNull();

    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "Teller",
        userId: fixture.owner.userId,
        sessionId: fixture.ownerSessionId,
      }),
    ).resolves.toMatchObject({ operation: "connect" });
  });

  it("rejects invalid provider/institution and operation targets at issue time", async () => {
    const fixture = await createFixture();

    await expect(
      createProviderAuthorizationState(
        {
          ...connectInput(fixture),
          institutionId: fixture.enableBankingInstitution.id,
        },
        STATE_SECRET,
      ),
    ).rejects.toThrow("Invalid provider authorization context");

    await expect(
      createProviderAuthorizationState(
        {
          ...connectInput(fixture),
          operation: "reconnect",
        },
        STATE_SECRET,
      ),
    ).rejects.toThrow("target connection");

    await expect(
      createProviderAuthorizationState(
        {
          ...connectInput(fixture),
          operation: "reconnect",
          institutionConnectionId: fixture.foreignTarget.id,
        },
        STATE_SECRET,
      ),
    ).rejects.toThrow("Invalid provider authorization target");
  });

  it("fails closed when a stored reauthorization target is changed to another user", async () => {
    const fixture = await createFixture();
    const token = await createProviderAuthorizationState(
      {
        ...connectInput(fixture),
        operation: "reconnect",
        institutionConnectionId: fixture.ownerTarget.id,
      },
      STATE_SECRET,
    );
    const claims = decodeClaims(token);

    await createDb()
      .update(providerAuthorizationAttempt)
      .set({ institution_connection_id: fixture.foreignTarget.id })
      .where(eq(providerAuthorizationAttempt.jti, claims.jti));

    await expect(
      consumeProviderAuthorizationState(token, STATE_SECRET, {
        providerName: "Teller",
        userId: fixture.owner.userId,
        sessionId: fixture.ownerSessionId,
      }),
    ).resolves.toBeNull();
  });
});
