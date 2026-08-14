import { makeSignature } from "better-auth/crypto";
import { env as cfEnv } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { handleTellerCallback } from "../../src/callbacks/teller";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { getAuth } from "../../src/lib/auth";
import { createDb } from "../../src/lib/db";
import {
  createProviderAuthorizationState,
  type ProviderAuthorizationOperation,
} from "../../src/providers/state";
import { resetTestDb, selfFetch, signUpTestUser, uniqueTestEmail } from "../helpers";

const DASHBOARD_ORIGIN = "http://localhost:3002";
const queueSend = vi.spyOn(cfEnv.WEBHOOK_QUEUE, "send").mockResolvedValue(undefined);

async function sessionIdForToken(token: string): Promise<string> {
  const row = await createDb().query.session.findFirst({ where: { token } });
  if (!row) throw new Error("Expected test session");
  return row.id;
}

async function signedSessionCookie(token: string): Promise<string> {
  const context = await getAuth().$context;
  const cookieName = context.authCookies.sessionToken.name;
  const signedToken = `${token}.${await makeSignature(token, context.secret)}`;
  return `${cookieName}=${signedToken}`;
}

async function postCompletion(
  token: string | null,
  body: unknown,
  origin: string | null = DASHBOARD_ORIGIN,
): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (origin) headers.set("Origin", origin);
  if (token) headers.set("Cookie", await signedSessionCookie(token));

  return selfFetch("/api/connections/teller/complete", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function createFixture() {
  const owner = await signUpTestUser(uniqueTestEmail("teller-completion-owner"));
  const other = await signUpTestUser(uniqueTestEmail("teller-completion-other"));
  const ownerSessionId = await sessionIdForToken(owner.token);
  const db = createDb();
  const [decoyTeller, teller] = await db
    .insert(provider)
    .values([
      { name: "Teller", logo_url: "https://example.test/decoy-teller.svg" },
      { name: "Teller", logo_url: "https://example.test/teller.svg" },
    ])
    .returning();
  if (!decoyTeller || !teller) throw new Error("Expected Teller providers");

  const [bank] = await db
    .insert(institution)
    .values({
      name: "Teller Bank",
      logo_url: "https://example.test/teller-bank.svg",
      provider_id: teller.id,
      provider_institution_id: "teller-bank",
    })
    .returning();
  if (!bank) throw new Error("Expected Teller institution");

  return { bank, db, decoyTeller, other, owner, ownerSessionId, teller };
}

async function createState(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  operation: ProviderAuthorizationOperation = "connect",
  institutionConnectionId?: number,
): Promise<string> {
  return createProviderAuthorizationState(
    {
      providerId: fixture.teller.id,
      providerName: "Teller",
      operation,
      userId: fixture.owner.userId,
      institutionId: fixture.bank.id,
      sessionId: fixture.ownerSessionId,
      institutionConnectionId,
    },
    process.env.GUILDERS_SECRET!,
  );
}

function expectSensitiveResponseHeaders(response: Response): void {
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("pragma")).toBe("no-cache");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}

describe("Teller connection completion", () => {
  beforeEach(async () => {
    await resetTestDb();
    queueSend.mockClear();
  });

  it("stores credentials from an authenticated body without echoing or logging them", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const accessToken = "teller-access-token-sentinel";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      const response = await postCompletion(fixture.owner.token, {
        access_token: accessToken,
        enrollment_id: "owner-enrollment",
        state,
      });
      const responseBody = await response.text();

      expect(response.status).toBe(200);
      expectSensitiveResponseHeaders(response);
      expect(responseBody).toBe('{"success":true}');
      expect(responseBody).not.toContain(accessToken);
      expect(responseBody).not.toContain(state);
      expect(JSON.stringify([...consoleError.mock.calls, ...consoleLog.mock.calls])).not.toContain(
        accessToken,
      );
      expect(JSON.stringify([...consoleError.mock.calls, ...consoleLog.mock.calls])).not.toContain(
        state,
      );
      expect(queueSend).toHaveBeenCalledTimes(1);

      const savedProviderConnection = await fixture.db.query.providerConnection.findFirst({
        where: { provider_id: fixture.teller.id, user_id: fixture.owner.userId },
      });
      expect(savedProviderConnection?.secret).toBe(accessToken);
      await expect(
        fixture.db.query.providerConnection.findFirst({
          where: { provider_id: fixture.decoyTeller.id, user_id: fixture.owner.userId },
        }),
      ).resolves.toBeUndefined();
      await expect(
        fixture.db.query.institutionConnection.findFirst({
          where: {
            institution_id: fixture.bank.id,
            provider_connection_id: savedProviderConnection?.id,
          },
        }),
      ).resolves.toMatchObject({ connection_id: "owner-enrollment" });

      const replay = await postCompletion(fixture.owner.token, {
        access_token: accessToken,
        enrollment_id: "owner-enrollment",
        state,
      });
      expect(replay.status).toBe(400);
      expectSensitiveResponseHeaders(replay);
      expect(await replay.text()).toBe('{"error":"Unable to complete Teller connection"}');
      expect(queueSend).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
      consoleLog.mockRestore();
    }
  });

  it("applies sensitive headers and generic errors to the trailing-slash route alias", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const cookie = await signedSessionCookie(fixture.owner.token);
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie,
      Origin: DASHBOARD_ORIGIN,
    };

    const success = await selfFetch("/api/connections/teller/complete/", {
      method: "POST",
      headers,
      body: JSON.stringify({
        access_token: "trailing-slash-token",
        enrollment_id: "trailing-slash-enrollment",
        state,
      }),
    });
    expect(success.status).toBe(200);
    expectSensitiveResponseHeaders(success);

    const credentialSentinel = "trailing-malformed-secret";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const malformed = await selfFetch("/api/connections/teller/complete/", {
        method: "POST",
        headers,
        body: `{"access_token":"${credentialSentinel}",`,
      });
      expect(malformed.status).toBe(400);
      expectSensitiveResponseHeaders(malformed);
      expect(await malformed.text()).toBe('{"error":"Unable to complete Teller connection"}');
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain(credentialSentinel);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("rejects another user and another live session without consuming the owner's state", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const authTest = (await getAuth().$context).test!;
    const secondOwnerSession = await authTest.login({ userId: fixture.owner.userId });

    const wrongUser = await postCompletion(fixture.other.token, {
      access_token: "foreign-token",
      enrollment_id: "foreign-enrollment",
      state,
    });
    const wrongSession = await postCompletion(secondOwnerSession.token, {
      access_token: "other-session-token",
      enrollment_id: "other-session-enrollment",
      state,
    });

    expect(wrongUser.status).toBe(400);
    expect(wrongSession.status).toBe(400);
    expect(queueSend).not.toHaveBeenCalled();
    await expect(
      fixture.db.query.providerConnection.findFirst({
        where: { provider_id: fixture.teller.id },
      }),
    ).resolves.toBeUndefined();

    const owner = await postCompletion(fixture.owner.token, {
      access_token: "owner-token",
      enrollment_id: "owner-enrollment",
      state,
    });
    expect(owner.status).toBe(200);
    expect(queueSend).toHaveBeenCalledTimes(1);
  });

  it("rejects untrusted origins and malformed bodies before state consumption", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const credentialSentinel = "malformed-credential-sentinel";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const malformedJson = await selfFetch("/api/connections/teller/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: await signedSessionCookie(fixture.owner.token),
          Origin: DASHBOARD_ORIGIN,
        },
        body: `{"access_token":"${credentialSentinel}",`,
      });
      expect(malformedJson.status).toBe(400);
      expectSensitiveResponseHeaders(malformedJson);
      expect(await malformedJson.text()).toBe('{"error":"Unable to complete Teller connection"}');

      const missingAuth = await postCompletion(null, {
        access_token: credentialSentinel,
        enrollment_id: "enrollment",
        state,
      });
      expect(missingAuth.status).toBe(401);
      expectSensitiveResponseHeaders(missingAuth);

      const missingOrigin = await postCompletion(
        fixture.owner.token,
        {
          access_token: credentialSentinel,
          enrollment_id: "enrollment",
          state,
        },
        null,
      );
      expect(missingOrigin.status).toBe(403);
      expectSensitiveResponseHeaders(missingOrigin);

      const wrongOrigin = await postCompletion(
        fixture.owner.token,
        {
          access_token: credentialSentinel,
          enrollment_id: "enrollment",
          state,
        },
        "https://attacker.example",
      );
      expect(wrongOrigin.status).toBe(403);
      expectSensitiveResponseHeaders(wrongOrigin);

      const malformed = await postCompletion(fixture.owner.token, {
        access_token: credentialSentinel,
        enrollment_id: "enrollment",
        state,
        user_id: fixture.owner.userId,
      });
      const malformedBody = await malformed.text();
      expect(malformed.status).toBe(400);
      expect(malformedBody).not.toContain(credentialSentinel);
      expect(malformedBody).not.toContain(state);
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain(credentialSentinel);
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain(state);
      expect(queueSend).not.toHaveBeenCalled();

      const success = await postCompletion(fixture.owner.token, {
        access_token: "owner-token",
        enrollment_id: "owner-enrollment",
        state,
      });
      expect(success.status).toBe(200);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("allows exactly one concurrent completion for a single state", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const body = {
      access_token: "concurrent-token",
      enrollment_id: "concurrent-enrollment",
      state,
    };

    const responses = await Promise.all([
      postCompletion(fixture.owner.token, body),
      postCompletion(fixture.owner.token, body),
    ]);

    expect(responses.map((response) => response.status).toSorted()).toEqual([200, 400]);
    expect(queueSend).toHaveBeenCalledTimes(1);
    const saved = await fixture.db.query.providerConnection.findMany({
      where: { provider_id: fixture.teller.id, user_id: fixture.owner.userId },
    });
    expect(saved).toHaveLength(1);
  });

  it("rotates only the state-bound connection during reauthorization", async () => {
    const fixture = await createFixture();
    const [savedProviderConnection] = await fixture.db
      .insert(providerConnection)
      .values({
        provider_id: fixture.teller.id,
        user_id: fixture.owner.userId,
        secret: "old-token",
      })
      .returning();
    if (!savedProviderConnection) throw new Error("Expected provider connection");

    const [target] = await fixture.db
      .insert(institutionConnection)
      .values({
        institution_id: fixture.bank.id,
        provider_connection_id: savedProviderConnection.id,
        connection_id: "old-enrollment",
      })
      .returning();
    if (!target) throw new Error("Expected institution connection");

    const state = await createState(fixture, "reconnect", target.id);
    const response = await postCompletion(fixture.owner.token, {
      access_token: "rotated-token",
      enrollment_id: "rotated-enrollment",
      state,
    });

    expect(response.status).toBe(200);
    await expect(
      fixture.db.query.providerConnection.findFirst({ where: { id: savedProviderConnection.id } }),
    ).resolves.toMatchObject({ secret: "rotated-token" });
    await expect(
      fixture.db.query.institutionConnection.findFirst({ where: { id: target.id } }),
    ).resolves.toMatchObject({ connection_id: "rotated-enrollment", broken: false });
    expect(queueSend).toHaveBeenCalledWith({
      source: "teller",
      eventType: "TRANSACTIONS_UPDATED",
      payload: {
        userId: fixture.owner.userId,
        institutionConnectionId: target.id,
      },
    });
  });

  it("rejects legacy credential query completion without consuming its state", async () => {
    const fixture = await createFixture();
    const state = await createState(fixture);
    const accessToken = "legacy-query-token";
    const url = new URL(
      `http://localhost:8787/callback/providers/teller?access_token=${accessToken}&enrollment_id=legacy-enrollment&state=${encodeURIComponent(state)}`,
    );

    const legacy = await handleTellerCallback(new Request(url), {
      WEBHOOK_QUEUE: cfEnv.WEBHOOK_QUEUE,
    } as unknown as Env);
    const legacyBody = await legacy.text();

    expect(legacy.status).toBe(405);
    expectSensitiveResponseHeaders(legacy);
    expect(legacyBody).not.toContain(accessToken);
    expect(legacyBody).not.toContain(state);
    expect(queueSend).not.toHaveBeenCalled();

    const success = await postCompletion(fixture.owner.token, {
      access_token: "body-only-token",
      enrollment_id: "body-only-enrollment",
      state,
    });
    expect(success.status).toBe(200);
  });
});
