import { makeSignature } from "better-auth/crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const enableBankingMocks = vi.hoisted(() => ({
  authorizeSession: vi.fn(),
}));

vi.mock("../../src/providers/enablebanking/client", () => ({
  EnableBankingClient: class {
    authorizeSession = enableBankingMocks.authorizeSession;
  },
}));

import { handleCallback } from "../../src/callbacks";
import { handleEnableBankingCallback } from "../../src/callbacks/enablebanking";
import { handleTellerCallback } from "../../src/callbacks/teller";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { getAuth } from "../../src/lib/auth";
import { createDb } from "../../src/lib/db";
import { createProviderAuthorizationState } from "../../src/providers/state";
import { resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

async function sessionIdForToken(token: string): Promise<string> {
  const row = await createDb().query.session.findFirst({ where: { token } });
  if (!row) throw new Error("Expected test session");
  return row.id;
}

async function callbackRequest(url: URL, token: string): Promise<Request> {
  const authContext = await getAuth().$context;
  const cookieName = authContext.authCookies.sessionToken.name;
  const signedToken = `${token}.${await makeSignature(token, authContext.secret)}`;
  return new Request(url, {
    headers: { Cookie: `${cookieName}=${signedToken}` },
  });
}

function callbackEnv(send = vi.fn()) {
  return {
    env: { WEBHOOK_QUEUE: { send } } as unknown as Env,
    send,
  };
}

async function tellerWebhookSignature(body: string, secret: string, timestamp: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return `t=${timestamp},v1=${Buffer.from(digest).toString("hex")}`;
}

describe("provider authorization callbacks", () => {
  beforeEach(async () => {
    await resetTestDb();
    enableBankingMocks.authorizeSession.mockReset();
    enableBankingMocks.authorizeSession.mockResolvedValue({
      session_id: "enablebanking-session",
    });
    process.env.ENABLEBANKING_CLIENT_ID = "test-client";
    process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY = "test-private-key";
  });

  it("rejects legacy Teller browser completion without reading or echoing query credentials", async () => {
    const accessToken = "legacy-access-token-sentinel";
    const state = "legacy-state-sentinel";
    const url = new URL(
      `http://localhost:8787/callback/providers/teller?access_token=${accessToken}&enrollment_id=legacy-enrollment&state=${state}`,
    );
    const { env, send } = callbackEnv();

    const response = await handleTellerCallback(new Request(url), env);
    const body = await response.text();

    expect(response.status).toBe(405);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(body).not.toContain(accessToken);
    expect(body).not.toContain(state);
    expect(send).not.toHaveBeenCalled();
  });

  it("preserves top-level signed Teller webhook dispatch and mapped queueing", async () => {
    const owner = await signUpTestUser(uniqueTestEmail("teller-webhook-owner"));
    const db = createDb();
    const [teller] = await db
      .insert(provider)
      .values({ name: "Teller", logo_url: "https://example.test/teller.svg" })
      .returning();
    if (!teller) throw new Error("Expected Teller provider");
    const [bank] = await db
      .insert(institution)
      .values({
        name: "Teller Webhook Bank",
        logo_url: "https://example.test/teller-webhook-bank.svg",
        provider_id: teller.id,
        provider_institution_id: "teller-webhook-bank",
      })
      .returning();
    if (!bank) throw new Error("Expected Teller institution");
    const [savedProviderConnection] = await db
      .insert(providerConnection)
      .values({
        provider_id: teller.id,
        user_id: owner.userId,
        secret: "stored-webhook-token",
      })
      .returning();
    if (!savedProviderConnection) throw new Error("Expected provider connection");
    const [savedInstitutionConnection] = await db
      .insert(institutionConnection)
      .values({
        institution_id: bank.id,
        provider_connection_id: savedProviderConnection.id,
        connection_id: "test-enrollment",
      })
      .returning();
    if (!savedInstitutionConnection) throw new Error("Expected institution connection");

    const webhookSecret = "teller-webhook-test-secret";
    const body = JSON.stringify({
      type: "transactions.processed",
      payload: { enrollment_id: "test-enrollment" },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const { env, send } = callbackEnv();
    const url = new URL("http://localhost:8787/callback/providers/teller");
    process.env.TELLER_WEBHOOK_SECRET = webhookSecret;

    try {
      const invalid = await handleCallback(
        new Request(url, {
          method: "POST",
          headers: { "teller-signature": `t=${timestamp},v1=invalid` },
          body,
        }),
        env,
        url,
      );
      expect(invalid.status).toBe(401);
      expect(send).not.toHaveBeenCalled();

      const valid = await handleCallback(
        new Request(url, {
          method: "POST",
          headers: {
            "teller-signature": await tellerWebhookSignature(body, webhookSecret, timestamp),
          },
          body,
        }),
        env,
        url,
      );
      expect(valid.status).toBe(200);
      await expect(valid.json()).resolves.toEqual({ received: true });
      expect(send).toHaveBeenCalledWith({
        source: "teller",
        eventType: "TRANSACTIONS_UPDATED",
        payload: {
          userId: owner.userId,
          institutionConnectionId: savedInstitutionConnection.id,
        },
      });
    } finally {
      delete process.env.TELLER_WEBHOOK_SECRET;
    }
  });

  it("prevents cross-provider state use and lets EnableBanking consume its own state once", async () => {
    const owner = await signUpTestUser(uniqueTestEmail("enablebanking-callback"));
    const sessionId = await sessionIdForToken(owner.token);
    const db = createDb();
    const [teller, decoyEnableBanking, enableBanking] = await db
      .insert(provider)
      .values([
        { name: "Teller", logo_url: "https://example.test/teller.svg" },
        {
          name: "EnableBanking",
          logo_url: "https://example.test/decoy-enablebanking.svg",
        },
        { name: "EnableBanking", logo_url: "https://example.test/enablebanking.svg" },
      ])
      .returning();
    if (!teller || !decoyEnableBanking || !enableBanking) {
      throw new Error("Expected provider fixtures");
    }
    const [tellerBank, enableBankingBank] = await db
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
    if (!tellerBank || !enableBankingBank) throw new Error("Expected institution fixtures");

    const tellerState = await createProviderAuthorizationState(
      {
        providerId: teller.id,
        providerName: "Teller",
        operation: "connect",
        userId: owner.userId,
        institutionId: tellerBank.id,
        sessionId,
      },
      process.env.GUILDERS_SECRET!,
    );
    const wrongProviderUrl = new URL(
      `http://localhost:8787/callback/providers/enablebanking?code=wrong-provider&state=${encodeURIComponent(tellerState)}`,
    );
    const { env, send } = callbackEnv();

    const wrongProvider = await handleEnableBankingCallback(
      await callbackRequest(wrongProviderUrl, owner.token),
      env,
      wrongProviderUrl,
    );
    expect(await wrongProvider.text()).toContain('stage: "error"');
    expect(enableBankingMocks.authorizeSession).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    const state = await createProviderAuthorizationState(
      {
        providerId: enableBanking.id,
        providerName: "EnableBanking",
        operation: "connect",
        userId: owner.userId,
        institutionId: enableBankingBank.id,
        sessionId,
      },
      process.env.GUILDERS_SECRET!,
    );
    const url = new URL(
      `http://localhost:8787/callback/providers/enablebanking?code=valid-code&state=${encodeURIComponent(state)}`,
    );

    const success = await handleEnableBankingCallback(
      await callbackRequest(url, owner.token),
      env,
      url,
    );
    expect(await success.text()).toContain('stage: "success"');
    expect(enableBankingMocks.authorizeSession).toHaveBeenCalledWith("valid-code");
    expect(send).toHaveBeenCalledTimes(1);
    await expect(
      db.query.providerConnection.findFirst({
        where: { provider_id: decoyEnableBanking.id, user_id: owner.userId },
      }),
    ).resolves.toBeUndefined();
    await expect(
      db.query.providerConnection.findFirst({
        where: { provider_id: enableBanking.id, user_id: owner.userId },
      }),
    ).resolves.toBeDefined();

    const replay = await handleEnableBankingCallback(
      await callbackRequest(url, owner.token),
      env,
      url,
    );
    expect(await replay.text()).toContain('stage: "error"');
    expect(enableBankingMocks.authorizeSession).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
