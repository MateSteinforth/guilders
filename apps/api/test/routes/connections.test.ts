import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const providerMocks = vi.hoisted(() => ({
  getProvider: vi.fn(),
  reconnect: vi.fn(),
  refreshConnection: vi.fn(),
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
import {
  ConnectionOwnershipError,
  findOwnedInstitutionConnection,
  findOwnedSyncedAccount,
} from "../../src/lib/connection-ownership";
import { createDb } from "../../src/lib/db";
import { syncConnectionData } from "../../src/lib/sync-connection-data";
import { authedFetch, resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

function insertedId(row: { id: number } | undefined): number {
  if (!row) throw new Error("Expected fixture insert to return an id");
  return row.id;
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
  let ownedInstitutionConnectionId: number;
  let foreignInstitutionConnectionId: number;
  let mismatchedInstitutionConnectionId: number;
  let ownedAccountId: number;
  let malformedAccountId: number;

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
    const ownerProviderConnectionId = insertedId(ownerProviderConnection);
    const foreignProviderConnectionId = insertedId(foreignProviderConnection);

    const [ownedConnection, foreignConnection, mismatchedConnection] = await db
      .insert(institutionConnection)
      .values([
        {
          connection_id: "owner-connection",
          institution_id: tellerInstitutionId,
          provider_connection_id: ownerProviderConnectionId,
        },
        {
          connection_id: "foreign-connection",
          institution_id: snapTradeInstitutionId,
          provider_connection_id: foreignProviderConnectionId,
        },
        {
          connection_id: "mismatched-connection",
          institution_id: snapTradeInstitutionId,
          provider_connection_id: ownerProviderConnectionId,
        },
      ])
      .returning({ id: institutionConnection.id });
    ownedInstitutionConnectionId = insertedId(ownedConnection);
    foreignInstitutionConnectionId = insertedId(foreignConnection);
    mismatchedInstitutionConnectionId = insertedId(mismatchedConnection);

    const [ownedAccount, malformedAccount] = await db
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
          name: "Malformed foreign-linked account",
          provider_account_id: "foreign-provider-account",
          subtype: AccountSubtypeEnum.brokerage,
          type: AccountTypeEnum.asset,
          user_id: userA,
          value: "200",
        },
      ])
      .returning({ id: account.id });
    ownedAccountId = insertedId(ownedAccount);
    malformedAccountId = insertedId(malformedAccount);
  });

  beforeEach(() => {
    providerMocks.getProvider.mockReset();
    providerMocks.reconnect.mockReset();
    providerMocks.refreshConnection.mockReset();
    providerMocks.reconnect.mockResolvedValue({
      success: true,
      data: { redirectURI: "https://provider.test/reconnect", type: "popup" },
    });
    providerMocks.refreshConnection.mockResolvedValue({
      success: true,
      data: { redirectURI: "https://provider.test/refresh", type: "popup" },
    });
    providerMocks.getProvider.mockReturnValue({
      reconnect: providerMocks.reconnect,
      refreshConnection: providerMocks.refreshConnection,
    });
  });

  afterAll(async () => {
    await resetTestDb();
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
        account_id: String(malformedAccountId),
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
      headers: { "Content-Type": "application/json" },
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: String(tellerProviderId),
        connection_id: String(ownedInstitutionConnectionId),
      }),
    });

    expect(response.status).toBe(200);
    expect(providerMocks.getProvider).toHaveBeenCalledWith("Teller");
    expect(providerMocks.refreshConnection).toHaveBeenCalledWith("owner-connection");
  });

  it("passes only the validated owned connection to reconnect", async () => {
    const response = await authedFetch("/api/connections/reconnect", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
      connectionId: "owner-connection",
    });
  });

  it("rejects account sync through another user's provider connection before provider calls", async () => {
    const response = await authedFetch("/api/connections/sync", tokenA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: String(malformedAccountId) }),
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

  it("rejects legacy provider/institution mismatch rows at the shared boundary", async () => {
    const db = createDb();

    await expect(
      findOwnedInstitutionConnection(db, {
        institutionConnectionId: mismatchedInstitutionConnectionId,
        userId: userA,
      }),
    ).resolves.toBeNull();
    await expect(
      findOwnedSyncedAccount(db, { accountId: malformedAccountId, userId: userA }),
    ).resolves.toBeNull();
  });
});
