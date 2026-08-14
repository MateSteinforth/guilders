import { beforeEach, describe, expect, it } from "vitest";

import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { createDb } from "../../src/lib/db";
import { TellerProvider } from "../../src/providers/teller/provider";
import type { ConnectResult, RefreshConnectionResult } from "../../src/providers/types";
import { resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

async function sessionIdForToken(token: string): Promise<string> {
  const row = await createDb().query.session.findFirst({ where: { token } });
  if (!row) throw new Error("Expected test session");
  return row.id;
}

function expectSeparateState(result: ConnectResult | RefreshConnectionResult): string {
  expect(result.success).toBe(true);
  expect(result.data?.authorizationState).toEqual(expect.any(String));
  const redirect = new URL(result.data!.redirectURI);
  const callback = redirect.searchParams.get("callback");
  expect(callback).toBe("https://api.example.test/callback/providers/teller");
  expect(redirect.searchParams.has("state")).toBe(false);
  expect(redirect.searchParams.has("access_token")).toBe(false);
  expect(callback).not.toContain("state");
  expect(callback).not.toContain("access_token");
  expect(result.data!.redirectURI).not.toContain(result.data!.authorizationState!);
  return result.data!.authorizationState!;
}

describe("Teller authorization transport", () => {
  beforeEach(async () => {
    await resetTestDb();
    process.env.TELLER_APPLICATION_ID = "test-teller-application";
    process.env.TELLER_ENVIRONMENT = "sandbox";
    process.env.NGROK_URL = "https://api.example.test";
  });

  it("keeps connect, reconnect, and refresh state out of callback URLs", async () => {
    const owner = await signUpTestUser(uniqueTestEmail("teller-url-owner"));
    const sessionId = await sessionIdForToken(owner.token);
    const db = createDb();
    const [teller] = await db
      .insert(provider)
      .values({ name: "Teller", logo_url: "https://example.test/teller.svg" })
      .returning();
    if (!teller) throw new Error("Expected Teller provider");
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
    const [savedProviderConnection] = await db
      .insert(providerConnection)
      .values({
        provider_id: teller.id,
        user_id: owner.userId,
        secret: "old-token",
      })
      .returning();
    if (!savedProviderConnection) throw new Error("Expected provider connection");
    const [savedInstitutionConnection] = await db
      .insert(institutionConnection)
      .values({
        institution_id: bank.id,
        provider_connection_id: savedProviderConnection.id,
        connection_id: "existing-enrollment",
      })
      .returning();
    if (!savedInstitutionConnection) throw new Error("Expected institution connection");

    const tellerProvider = new TellerProvider();
    const connectState = expectSeparateState(
      await tellerProvider.connect({
        providerId: teller.id,
        institutionId: bank.id,
        sessionId,
        userId: owner.userId,
        operation: "connect",
      }),
    );
    const reconnectState = expectSeparateState(
      await tellerProvider.reconnect({
        providerId: teller.id,
        institutionId: bank.id,
        institutionConnectionId: savedInstitutionConnection.id,
        connectionId: savedInstitutionConnection.connection_id!,
        sessionId,
        userId: owner.userId,
        operation: "reconnect",
      }),
    );
    const refreshState = expectSeparateState(
      await tellerProvider.refreshConnection({
        providerId: teller.id,
        institutionId: bank.id,
        institutionConnectionId: savedInstitutionConnection.id,
        connectionId: savedInstitutionConnection.connection_id!,
        sessionId,
        userId: owner.userId,
        operation: "refresh",
      }),
    );

    expect(new Set([connectState, reconnectState, refreshState]).size).toBe(3);
  });
});
