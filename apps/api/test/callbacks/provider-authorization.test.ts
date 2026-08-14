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

import { handleEnableBankingCallback } from "../../src/callbacks/enablebanking";
import { handleTellerCallback } from "../../src/callbacks/teller";
import { institution } from "../../src/db/schema/institutions";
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

  it("binds Teller completion to the initiating session and rejects replay", async () => {
    const owner = await signUpTestUser(uniqueTestEmail("teller-callback-owner"));
    const other = await signUpTestUser(uniqueTestEmail("teller-callback-other"));
    const sessionId = await sessionIdForToken(owner.token);
    const db = createDb();
    const [decoyTeller, teller] = await db
      .insert(provider)
      .values([
        { name: "Teller", logo_url: "https://example.test/decoy-teller.svg" },
        { name: "Teller", logo_url: "https://example.test/teller.svg" },
      ])
      .returning();
    if (!decoyTeller || !teller) throw new Error("Expected Teller fixtures");
    const [bank] = await db
      .insert(institution)
      .values({
        name: "Teller Bank",
        logo_url: "https://example.test/teller-bank.svg",
        provider_id: teller.id,
        provider_institution_id: "teller-bank",
      })
      .returning();
    if (!bank) throw new Error("Expected institution fixture");

    const state = await createProviderAuthorizationState(
      {
        providerId: teller.id,
        providerName: "Teller",
        operation: "connect",
        userId: owner.userId,
        institutionId: bank.id,
        sessionId,
      },
      process.env.GUILDERS_SECRET!,
    );
    const url = new URL(
      `http://localhost:8787/callback/providers/teller?access_token=owner-token&enrollment_id=owner-enrollment&state=${encodeURIComponent(state)}`,
    );
    const { env, send } = callbackEnv();

    const wrongSession = await handleTellerCallback(
      await callbackRequest(url, other.token),
      env,
      url,
    );
    expect(await wrongSession.text()).toContain('stage: "error"');
    expect(send).not.toHaveBeenCalled();

    const success = await handleTellerCallback(await callbackRequest(url, owner.token), env, url);
    expect(await success.text()).toContain('stage: "success"');
    expect(send).toHaveBeenCalledTimes(1);

    const replay = await handleTellerCallback(await callbackRequest(url, owner.token), env, url);
    expect(await replay.text()).toContain('stage: "error"');
    expect(send).toHaveBeenCalledTimes(1);

    const storedProviderConnection = await db.query.providerConnection.findFirst({
      where: { provider_id: teller.id, user_id: owner.userId },
    });
    expect(storedProviderConnection?.secret).toBe("owner-token");
    await expect(
      db.query.providerConnection.findFirst({
        where: { provider_id: decoyTeller.id, user_id: owner.userId },
      }),
    ).resolves.toBeUndefined();
    const storedConnection = await db.query.institutionConnection.findFirst({
      where: {
        institution_id: bank.id,
        provider_connection_id: storedProviderConnection?.id,
      },
    });
    expect(storedConnection?.connection_id).toBe("owner-enrollment");
    if (!storedConnection) throw new Error("Expected stored Teller connection");

    const reconnectState = await createProviderAuthorizationState(
      {
        providerId: teller.id,
        providerName: "Teller",
        operation: "reconnect",
        userId: owner.userId,
        institutionId: bank.id,
        sessionId,
        institutionConnectionId: storedConnection.id,
      },
      process.env.GUILDERS_SECRET!,
    );
    const reconnectUrl = new URL(
      `http://localhost:8787/callback/providers/teller?access_token=rotated-token&enrollment_id=rotated-enrollment&state=${encodeURIComponent(reconnectState)}`,
    );
    const reconnect = await handleTellerCallback(
      await callbackRequest(reconnectUrl, owner.token),
      env,
      reconnectUrl,
    );
    expect(await reconnect.text()).toContain('stage: "success"');
    expect(send).toHaveBeenCalledTimes(2);

    const rotatedProviderConnection = await db.query.providerConnection.findFirst({
      where: { id: storedProviderConnection?.id },
    });
    const rotatedConnection = await db.query.institutionConnection.findFirst({
      where: { id: storedConnection.id },
    });
    expect(rotatedProviderConnection?.secret).toBe("rotated-token");
    expect(rotatedConnection?.connection_id).toBe("rotated-enrollment");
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
