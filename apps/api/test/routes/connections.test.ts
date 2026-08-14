import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const providerMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  getProvider: vi.fn(),
  reconnect: vi.fn(),
  refreshConnection: vi.fn(),
  registerUser: vi.fn(),
}));

vi.mock("../../src/providers", () => ({
  getProvider: providerMocks.getProvider,
}));

import { account } from "../../src/db/schema/accounts";
import { AccountSubtypeEnum, AccountTypeEnum } from "../../src/db/schema/enums";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { ConnectionOwnershipError } from "../../src/lib/connection-ownership";
import { createDb } from "../../src/lib/db";
import { syncConnectionData } from "../../src/lib/sync-connection-data";
import { authedFetch, resetTestDb, selfFetch, signUpTestUser, uniqueTestEmail } from "../helpers";

function insertedId(row: { id: number } | undefined): number {
  if (!row) throw new Error("Expected fixture insert to return an id");
  return row.id;
}

function expectPublicProviderConnection(
  value: Record<string, unknown>,
  expected: { id: number; providerId: number },
): void {
  expect(Object.keys(value).toSorted()).toEqual(["created_at", "id", "provider_id", "updated_at"]);
  expect(value.id).toBe(expected.id);
  expect(value.provider_id).toBe(expected.providerId);
  expect(value.created_at).toEqual(expect.any(String));
  expect(value.updated_at).toEqual(expect.any(String));
}

function expectPublicInstitutionConnection(value: Record<string, unknown>): void {
  expect(Object.keys(value).toSorted()).toEqual([
    "broken",
    "connection_id",
    "created_at",
    "id",
    "institution",
    "institution_id",
    "provider_connection",
    "provider_connection_id",
  ]);
}

describe("Connection ownership", () => {
  let tokenA: string;
  let userA: string;
  let userB: string;
  let tellerProviderId: number;
  let snapTradeProviderId: number;
  let tellerInstitutionId: number;
  let alternateTellerInstitutionId: number;
  let snapTradeInstitutionId: number;
  let ownerProviderConnectionId: number;
  let foreignProviderConnectionId: number;
  let ownedInstitutionConnectionId: number;
  let foreignInstitutionConnectionId: number;
  let ownedAccountId: number;
  let foreignAccountId: number;

  beforeAll(async () => {
    const firstUser = await signUpTestUser(uniqueTestEmail("connections-owner"));
    const secondUser = await signUpTestUser(uniqueTestEmail("connections-foreign"));
    tokenA = firstUser.token;
    userA = firstUser.userId;
    userB = secondUser.userId;

    const db = createDb();
    const [tellerProvider, snapTradeProvider] = await db
      .insert(provider)
      .values([
        { name: "Teller", logo_url: "https://example.test/teller.svg" },
        { name: "SnapTrade", logo_url: "https://example.test/snaptrade.svg" },
      ])
      .returning({ id: provider.id });
    tellerProviderId = insertedId(tellerProvider);
    snapTradeProviderId = insertedId(snapTradeProvider);

    const [tellerInstitution, alternateTellerInstitution, snapTradeInstitution] = await db
      .insert(institution)
      .values([
        {
          name: "Owner Bank",
          logo_url: "https://example.test/owner-bank.svg",
          provider_id: tellerProviderId,
          provider_institution_id: "owner-bank",
        },
        {
          name: "Alternate Owner Bank",
          logo_url: "https://example.test/alternate-owner-bank.svg",
          provider_id: tellerProviderId,
          provider_institution_id: "alternate-owner-bank",
        },
        {
          name: "Foreign Brokerage",
          logo_url: "https://example.test/foreign-brokerage.svg",
          provider_id: snapTradeProviderId,
          provider_institution_id: "foreign-brokerage",
        },
      ])
      .returning({ id: institution.id });
    tellerInstitutionId = insertedId(tellerInstitution);
    alternateTellerInstitutionId = insertedId(alternateTellerInstitution);
    snapTradeInstitutionId = insertedId(snapTradeInstitution);

    const [ownerProviderConnection, foreignProviderConnection] = await db
      .insert(providerConnection)
      .values([
        { provider_id: tellerProviderId, user_id: userA, secret: "owner-secret" },
        { provider_id: snapTradeProviderId, user_id: userB, secret: "foreign-secret" },
      ])
      .returning({ id: providerConnection.id });
    ownerProviderConnectionId = insertedId(ownerProviderConnection);
    foreignProviderConnectionId = insertedId(foreignProviderConnection);

    const [ownedConnection, foreignConnection] = await db
      .insert(institutionConnection)
      .values([
        {
          connection_id: "owner-connection",
          institution_id: tellerInstitutionId,
          provider_connection_id: ownerProviderConnectionId,
          provider_id: tellerProviderId,
          user_id: userA,
        },
        {
          connection_id: "foreign-connection",
          institution_id: snapTradeInstitutionId,
          provider_connection_id: foreignProviderConnectionId,
          provider_id: snapTradeProviderId,
          user_id: userB,
        },
      ])
      .returning({ id: institutionConnection.id });
    ownedInstitutionConnectionId = insertedId(ownedConnection);
    foreignInstitutionConnectionId = insertedId(foreignConnection);

    const [ownedAccount, foreignAccount] = await db
      .insert(account)
      .values([
        {
          currency: "EUR",
          institution_connection_id: ownedInstitutionConnectionId,
          name: "Owned synced account",
          provider_account_id: "owner-provider-account",
          subtype: AccountSubtypeEnum.depository,
          type: AccountTypeEnum.asset,
          user_id: userA,
          value: "100",
        },
        {
          currency: "EUR",
          institution_connection_id: foreignInstitutionConnectionId,
          name: "Foreign synced account",
          provider_account_id: "foreign-provider-account",
          subtype: AccountSubtypeEnum.brokerage,
          type: AccountTypeEnum.asset,
          user_id: userB,
          value: "200",
        },
      ])
      .returning({ id: account.id });
    ownedAccountId = insertedId(ownedAccount);
    foreignAccountId = insertedId(foreignAccount);
  });

  beforeEach(() => {
    providerMocks.connect.mockReset();
    providerMocks.getProvider.mockReset();
    providerMocks.reconnect.mockReset();
    providerMocks.refreshConnection.mockReset();
    providerMocks.registerUser.mockReset();
    providerMocks.connect.mockResolvedValue({
      success: true,
      data: {
        redirectURI: "https://provider.test/connect",
        type: "popup",
        authorizationState: "connect-state",
      },
    });
    providerMocks.reconnect.mockResolvedValue({
      success: true,
      data: {
        redirectURI: "https://provider.test/reconnect",
        type: "popup",
        authorizationState: "reconnect-state",
      },
    });
    providerMocks.refreshConnection.mockResolvedValue({
      success: true,
      data: {
        redirectURI: "https://provider.test/refresh",
        type: "popup",
        authorizationState: "refresh-state",
      },
    });
    providerMocks.registerUser.mockResolvedValue({
      success: true,
      data: { userId: userA, userSecret: "rotated-owner-secret" },
    });
    providerMocks.getProvider.mockReturnValue({
      connect: providerMocks.connect,
      reconnect: providerMocks.reconnect,
      refreshConnection: providerMocks.refreshConnection,
      registerUser: providerMocks.registerUser,
    });
  });

  afterAll(async () => {
    await resetTestDb();
  });

  it("returns only explicit public provider-connection fields", async () => {
    const listResponse = await authedFetch("/api/provider-connection", tokenA);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as Array<Record<string, unknown>>;
    expect(list).toHaveLength(1);
    expectPublicProviderConnection(list[0]!, {
      id: ownerProviderConnectionId,
      providerId: tellerProviderId,
    });

    const detailResponse = await authedFetch(
      `/api/provider-connection/${ownerProviderConnectionId}`,
      tokenA,
    );
    expect(detailResponse.status).toBe(200);
    expectPublicProviderConnection((await detailResponse.json()) as Record<string, unknown>, {
      id: ownerProviderConnectionId,
      providerId: tellerProviderId,
    });

    const foreignResponse = await authedFetch(
      `/api/provider-connection/${foreignProviderConnectionId}`,
      tokenA,
    );
    expect(foreignResponse.status).toBe(404);
  });

  it("redacts nested provider credentials from institution connections", async () => {
    const listResponse = await authedFetch("/api/institution-connection", tokenA);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as Array<Record<string, unknown>>;
    expect(list.some((item) => item.id === foreignInstitutionConnectionId)).toBe(false);
    const owned = list.find((item) => item.id === ownedInstitutionConnectionId);
    expect(owned).toBeDefined();
    expectPublicInstitutionConnection(owned!);
    expectPublicProviderConnection(owned!.provider_connection as Record<string, unknown>, {
      id: ownerProviderConnectionId,
      providerId: tellerProviderId,
    });

    const detailResponse = await authedFetch(
      `/api/institution-connection/${ownedInstitutionConnectionId}`,
      tokenA,
    );
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as Record<string, unknown>;
    expectPublicInstitutionConnection(detail);
    expectPublicProviderConnection(detail.provider_connection as Record<string, unknown>, {
      id: ownerProviderConnectionId,
      providerId: tellerProviderId,
    });

    const foreignResponse = await authedFetch(
      `/api/institution-connection/${foreignInstitutionConnectionId}`,
      tokenA,
    );
    expect(foreignResponse.status).toBe(404);
  });

  it("stores registration credentials while returning only public metadata", async () => {
    const response = await authedFetch("/api/connections/register", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider_id: String(tellerProviderId) }),
    });

    expect(response.status).toBe(200);
    expectPublicProviderConnection((await response.json()) as Record<string, unknown>, {
      id: ownerProviderConnectionId,
      providerId: tellerProviderId,
    });
    const stored = await createDb().query.providerConnection.findFirst({
      where: { id: ownerProviderConnectionId },
    });
    expect(stored?.secret).toBe("rotated-owner-secret");

    const createResponse = await authedFetch("/api/connections/register", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider_id: String(snapTradeProviderId) }),
    });
    expect(createResponse.status).toBe(200);
    const created = (await createResponse.json()) as Record<string, unknown>;
    expect(created.id).toEqual(expect.any(Number));
    expectPublicProviderConnection(created, {
      id: created.id as number,
      providerId: snapTradeProviderId,
    });
    const inserted = await createDb().query.providerConnection.findFirst({
      where: { user_id: userA, provider_id: snapTradeProviderId },
    });
    expect(inserted?.id).toBe(created.id);
    expect(inserted?.secret).toBe("rotated-owner-secret");
  });

  it("does not echo or log upstream registration credentials on failure", async () => {
    const credentialSentinel = "upstream-secret-sentinel";
    providerMocks.registerUser.mockResolvedValueOnce({
      success: false,
      error: `provider rejected ${credentialSentinel}`,
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await authedFetch("/api/connections/register", tokenA, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider_id: String(tellerProviderId) }),
      });

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain(credentialSentinel);
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain(credentialSentinel);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("omits provider credentials from OpenAPI contracts", async () => {
    const response = await selfFetch("/openapi/json");
    expect(response.status).toBe(200);
    const spec = (await response.json()) as {
      components?: { schemas?: Record<string, unknown> };
      paths?: Record<string, unknown>;
    };
    const providerSchema = spec.components?.schemas?.ProviderConnection as
      | { properties?: Record<string, unknown> }
      | undefined;
    const institutionConnectionSchema = spec.components?.schemas?.InstitutionConnection as
      | { properties?: Record<string, unknown> }
      | undefined;

    expect(Object.keys(providerSchema?.properties ?? {}).toSorted()).toEqual([
      "created_at",
      "id",
      "provider_id",
      "updated_at",
    ]);
    expect(Object.keys(institutionConnectionSchema?.properties ?? {}).toSorted()).toEqual([
      "broken",
      "connection_id",
      "created_at",
      "id",
      "institution_id",
      "provider_connection_id",
    ]);
    const publicContracts = {
      institutionConnectionSchema,
      providerSchema,
      registration: spec.paths?.["/api/connections/register"],
      providerConnections: spec.paths?.["/api/provider-connection"],
      providerConnection: spec.paths?.["/api/provider-connection/{id}"],
      institutionConnections: spec.paths?.["/api/institution-connection"],
      institutionConnection: spec.paths?.["/api/institution-connection/{id}"],
    };
    expect(spec.paths?.["/api/connections/teller/complete"]).toBeUndefined();
    for (const path of [
      "/api/connections",
      "/api/connections/reconnect",
      "/api/connections/refresh",
    ]) {
      const operation = (spec.paths?.[path] as { post?: { security?: unknown } } | undefined)?.post;
      expect(operation?.security).toEqual([{ bearerAuth: [] }]);
    }
    const serializedContracts = JSON.stringify(publicContracts);
    expect(serializedContracts).not.toContain('"secret":');
    expect(serializedContracts).not.toContain('"user_id":');
  });

  it("binds create initiation to the validated provider, institution, user, and session", async () => {
    const response = await authedFetch("/api/connections", tokenA, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3002",
      },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        institution_id: String(tellerInstitutionId),
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    await expect(response.clone().json()).resolves.toMatchObject({
      authorizationState: "connect-state",
    });
    expect(providerMocks.getProvider).toHaveBeenCalledWith("Teller");
    expect(providerMocks.connect).toHaveBeenCalledWith({
      userId: userA,
      institutionId: tellerInstitutionId,
      providerId: tellerProviderId,
      sessionId: expect.any(String),
      operation: "connect",
    });
  });

  it("rejects every Teller initiation operation from missing or untrusted origins", async () => {
    const requests = [
      {
        path: "/api/connections",
        body: {
          provider_id: String(tellerProviderId),
          institution_id: String(tellerInstitutionId),
        },
      },
      {
        path: "/api/connections/reconnect",
        body: {
          provider_id: String(tellerProviderId),
          institution_id: String(tellerInstitutionId),
          account_id: String(ownedAccountId),
        },
      },
      {
        path: "/api/connections/refresh",
        body: {
          provider_id: String(tellerProviderId),
          connection_id: String(ownedInstitutionConnectionId),
        },
      },
    ];

    for (const request of requests) {
      for (const origin of [undefined, "https://attacker.example"]) {
        const headers = new Headers({ "Content-Type": "application/json" });
        if (origin) headers.set("Origin", origin);
        const response = await authedFetch(request.path, tokenA, {
          method: "POST",
          headers,
          body: JSON.stringify(request.body),
        });
        expect(response.status).toBe(403);
      }
    }

    expect(providerMocks.getProvider).not.toHaveBeenCalled();
    expect(providerMocks.connect).not.toHaveBeenCalled();
    expect(providerMocks.reconnect).not.toHaveBeenCalled();
    expect(providerMocks.refreshConnection).not.toHaveBeenCalled();
  });

  it("rejects create when the institution does not belong to the requested provider", async () => {
    const response = await authedFetch("/api/connections", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        institution_id: String(snapTradeInstitutionId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
  });

  it("rejects reconnect through another user's provider connection before provider calls", async () => {
    const response = await authedFetch("/api/connections/reconnect", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(snapTradeProviderId),
        institution_id: String(snapTradeInstitutionId),
        account_id: String(foreignAccountId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
    expect(providerMocks.reconnect).not.toHaveBeenCalled();
  });

  it("rejects reconnect when the requested provider does not match the account chain", async () => {
    const response = await authedFetch("/api/connections/reconnect", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(snapTradeProviderId),
        institution_id: String(snapTradeInstitutionId),
        account_id: String(ownedAccountId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
  });

  it("rejects reconnect when the requested institution does not match the account chain", async () => {
    const response = await authedFetch("/api/connections/reconnect", tokenA, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3002",
      },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        institution_id: String(alternateTellerInstitutionId),
        account_id: String(ownedAccountId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
  });

  it("rejects refresh through another user's provider connection before provider calls", async () => {
    const response = await authedFetch("/api/connections/refresh", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(snapTradeProviderId),
        connection_id: String(foreignInstitutionConnectionId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
    expect(providerMocks.refreshConnection).not.toHaveBeenCalled();
  });

  it("rejects refresh when the requested provider does not match the connection chain", async () => {
    const response = await authedFetch("/api/connections/refresh", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(snapTradeProviderId),
        connection_id: String(ownedInstitutionConnectionId),
      }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
    expect(providerMocks.refreshConnection).not.toHaveBeenCalled();
  });

  it("passes only the validated owned connection to refresh", async () => {
    const response = await authedFetch("/api/connections/refresh", tokenA, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3002",
      },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        connection_id: String(ownedInstitutionConnectionId),
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.clone().json()).resolves.toMatchObject({
      authorizationState: "refresh-state",
    });
    expect(providerMocks.getProvider).toHaveBeenCalledWith("Teller");
    expect(providerMocks.refreshConnection).toHaveBeenCalledWith({
      userId: userA,
      institutionId: tellerInstitutionId,
      providerId: tellerProviderId,
      sessionId: expect.any(String),
      operation: "refresh",
      connectionId: "owner-connection",
      institutionConnectionId: ownedInstitutionConnectionId,
    });
  });

  it("passes only the validated owned connection to reconnect", async () => {
    const response = await authedFetch("/api/connections/reconnect", tokenA, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3002",
      },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        institution_id: String(tellerInstitutionId),
        account_id: String(ownedAccountId),
      }),
    });

    expect(response.status).toBe(200);
    expect(providerMocks.getProvider).toHaveBeenCalledWith("Teller");
    expect(providerMocks.reconnect).toHaveBeenCalledWith({
      userId: userA,
      institutionId: tellerInstitutionId,
      providerId: tellerProviderId,
      sessionId: expect.any(String),
      operation: "reconnect",
      connectionId: "owner-connection",
      institutionConnectionId: ownedInstitutionConnectionId,
    });
  });

  it("rejects account sync through another user's provider connection before provider calls", async () => {
    const response = await authedFetch("/api/connections/sync", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: String(foreignAccountId) }),
    });

    expect(response.status).toBe(404);
    expect(providerMocks.getProvider).not.toHaveBeenCalled();
  });

  it("rejects connection sync for the wrong owner or provider before provider calls", async () => {
    await expect(
      syncConnectionData({
        providerName: "SnapTrade",
        userId: userA,
        institutionConnectionId: foreignInstitutionConnectionId,
      }),
    ).rejects.toBeInstanceOf(ConnectionOwnershipError);

    await expect(
      syncConnectionData({
        providerName: "SnapTrade",
        userId: userA,
        institutionConnectionId: ownedInstitutionConnectionId,
      }),
    ).rejects.toBeInstanceOf(ConnectionOwnershipError);

    expect(providerMocks.getProvider).not.toHaveBeenCalled();
  });
});
