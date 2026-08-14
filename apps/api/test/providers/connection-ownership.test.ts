import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  enableBankingGetAccountTransactions: vi.fn(),
  tellerListAllTransactions: vi.fn(),
}));

vi.mock("../../src/providers/enablebanking/client", () => ({
  EnableBankingClient: class {
    getAccountTransactions = clientMocks.enableBankingGetAccountTransactions;
  },
}));

vi.mock("../../src/providers/teller/client", () => ({
  listAllTransactions: clientMocks.tellerListAllTransactions,
}));

import { account } from "../../src/db/schema/accounts";
import { AccountSubtypeEnum, AccountTypeEnum } from "../../src/db/schema/enums";
import { institutionConnection } from "../../src/db/schema/institution-connections";
import { institution } from "../../src/db/schema/institutions";
import { providerConnection } from "../../src/db/schema/provider-connections";
import { provider } from "../../src/db/schema/providers";
import { createDb } from "../../src/lib/db";
import { EnableBankingProvider } from "../../src/providers/enablebanking/provider";
import { TellerProvider } from "../../src/providers/teller/provider";
import { resetTestDb, signUpTestUser, uniqueTestEmail } from "../helpers";

function insertedId(row: { id: number } | undefined): number {
  if (!row) throw new Error("Expected fixture insert to return an id");
  return row.id;
}

describe("Provider transaction account ownership", () => {
  let userA: string;
  let userB: string;
  let ownerTellerConnectionId: number;
  let foreignTellerConnectionId: number;
  let ownerEnableBankingConnectionId: number;
  let foreignEnableBankingConnectionId: number;
  let ownerTellerAccountId: number;
  let foreignTellerAccountId: number;
  let ownerEnableBankingAccountId: number;
  let foreignEnableBankingAccountId: number;
  let previousEnableBankingClientId: string | undefined;
  let previousEnableBankingPrivateKey: string | undefined;

  beforeAll(async () => {
    previousEnableBankingClientId = process.env.ENABLEBANKING_CLIENT_ID;
    previousEnableBankingPrivateKey = process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY;
    process.env.ENABLEBANKING_CLIENT_ID = "test-client-id";
    process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY = "test-private-key";

    const firstUser = await signUpTestUser(uniqueTestEmail("provider-owner"));
    const secondUser = await signUpTestUser(uniqueTestEmail("provider-foreign"));
    userA = firstUser.userId;
    userB = secondUser.userId;

    const db = createDb();
    const [tellerProvider, enableBankingProvider] = await db
      .insert(provider)
      .values([
        { name: "Teller", logo_url: "https://example.test/teller.svg" },
        { name: "EnableBanking", logo_url: "https://example.test/enablebanking.svg" },
      ])
      .returning({ id: provider.id });
    const tellerProviderId = insertedId(tellerProvider);
    const enableBankingProviderId = insertedId(enableBankingProvider);

    const [tellerInstitution, enableBankingInstitution] = await db
      .insert(institution)
      .values([
        {
          name: "Teller Test Bank",
          logo_url: "https://example.test/teller-bank.svg",
          provider_id: tellerProviderId,
          provider_institution_id: "teller-test-bank",
        },
        {
          name: "EnableBanking Test Bank",
          logo_url: "https://example.test/enablebanking-bank.svg",
          provider_id: enableBankingProviderId,
          provider_institution_id: "enablebanking-test-bank",
        },
      ])
      .returning({ id: institution.id });
    const tellerInstitutionId = insertedId(tellerInstitution);
    const enableBankingInstitutionId = insertedId(enableBankingInstitution);

    const [ownerTellerProviderConnection, foreignTellerProviderConnection] = await db
      .insert(providerConnection)
      .values([
        { provider_id: tellerProviderId, user_id: userA, secret: "owner-teller-secret" },
        { provider_id: tellerProviderId, user_id: userB, secret: "foreign-teller-secret" },
      ])
      .returning({ id: providerConnection.id });
    const [ownerEnableBankingProviderConnection, foreignEnableBankingProviderConnection] = await db
      .insert(providerConnection)
      .values([
        { provider_id: enableBankingProviderId, user_id: userA },
        { provider_id: enableBankingProviderId, user_id: userB },
      ])
      .returning({ id: providerConnection.id });

    const [ownerTellerConnection, foreignTellerConnection] = await db
      .insert(institutionConnection)
      .values([
        {
          connection_id: "owner-teller-connection",
          institution_id: tellerInstitutionId,
          provider_connection_id: insertedId(ownerTellerProviderConnection),
        },
        {
          connection_id: "foreign-teller-connection",
          institution_id: tellerInstitutionId,
          provider_connection_id: insertedId(foreignTellerProviderConnection),
        },
      ])
      .returning({ id: institutionConnection.id });
    ownerTellerConnectionId = insertedId(ownerTellerConnection);
    foreignTellerConnectionId = insertedId(foreignTellerConnection);

    const [ownerEnableBankingConnection, foreignEnableBankingConnection] = await db
      .insert(institutionConnection)
      .values([
        {
          connection_id: "owner-enablebanking-connection",
          institution_id: enableBankingInstitutionId,
          provider_connection_id: insertedId(ownerEnableBankingProviderConnection),
        },
        {
          connection_id: "foreign-enablebanking-connection",
          institution_id: enableBankingInstitutionId,
          provider_connection_id: insertedId(foreignEnableBankingProviderConnection),
        },
      ])
      .returning({ id: institutionConnection.id });
    ownerEnableBankingConnectionId = insertedId(ownerEnableBankingConnection);
    foreignEnableBankingConnectionId = insertedId(foreignEnableBankingConnection);

    const [ownerTellerAccount, foreignTellerAccount, ownerEnableAccount, foreignEnableAccount] =
      await db
        .insert(account)
        .values([
          {
            currency: "EUR",
            institution_connection_id: ownerTellerConnectionId,
            name: "Owner Teller account",
            provider_account_id: "duplicate-teller-account",
            subtype: AccountSubtypeEnum.depository,
            type: AccountTypeEnum.asset,
            user_id: userA,
            value: "100",
          },
          {
            currency: "EUR",
            institution_connection_id: foreignTellerConnectionId,
            name: "Foreign Teller account",
            provider_account_id: "duplicate-teller-account",
            subtype: AccountSubtypeEnum.depository,
            type: AccountTypeEnum.asset,
            user_id: userB,
            value: "200",
          },
          {
            currency: "EUR",
            institution_connection_id: ownerEnableBankingConnectionId,
            name: "Owner EnableBanking account",
            provider_account_id: "duplicate-enablebanking-account",
            subtype: AccountSubtypeEnum.depository,
            type: AccountTypeEnum.asset,
            user_id: userA,
            value: "300",
          },
          {
            currency: "EUR",
            institution_connection_id: foreignEnableBankingConnectionId,
            name: "Foreign EnableBanking account",
            provider_account_id: "duplicate-enablebanking-account",
            subtype: AccountSubtypeEnum.depository,
            type: AccountTypeEnum.asset,
            user_id: userB,
            value: "400",
          },
        ])
        .returning({ id: account.id });
    ownerTellerAccountId = insertedId(ownerTellerAccount);
    foreignTellerAccountId = insertedId(foreignTellerAccount);
    ownerEnableBankingAccountId = insertedId(ownerEnableAccount);
    foreignEnableBankingAccountId = insertedId(foreignEnableAccount);
  });

  beforeEach(() => {
    clientMocks.tellerListAllTransactions.mockReset();
    clientMocks.enableBankingGetAccountTransactions.mockReset();
  });

  afterAll(async () => {
    if (previousEnableBankingClientId === undefined) {
      delete process.env.ENABLEBANKING_CLIENT_ID;
    } else {
      process.env.ENABLEBANKING_CLIENT_ID = previousEnableBankingClientId;
    }
    if (previousEnableBankingPrivateKey === undefined) {
      delete process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY;
    } else {
      process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY = previousEnableBankingPrivateKey;
    }
    await resetTestDb();
  });

  it("binds Teller duplicate provider IDs to the exact owned local account", async () => {
    clientMocks.tellerListAllTransactions.mockResolvedValue([
      {
        amount: "-12.34",
        date: "2026-08-14",
        description: "Owned Teller transaction",
        id: "teller-transaction",
      },
    ]);
    const teller = new TellerProvider();

    const transactions = await teller.getTransactions({
      accountId: "duplicate-teller-account",
      guildersAccountId: ownerTellerAccountId,
      institutionConnectionId: ownerTellerConnectionId,
      userId: userA,
    });

    expect(clientMocks.tellerListAllTransactions).toHaveBeenCalledWith(
      "owner-teller-secret",
      "duplicate-teller-account",
    );
    expect(transactions).toHaveLength(1);
    expect(transactions[0]?.account_id).toBe(ownerTellerAccountId);

    clientMocks.tellerListAllTransactions.mockClear();
    await expect(
      teller.getTransactions({
        accountId: "duplicate-teller-account",
        guildersAccountId: foreignTellerAccountId,
        institutionConnectionId: foreignTellerConnectionId,
        userId: userA,
      }),
    ).rejects.toThrow("Account or access token not found");
    expect(clientMocks.tellerListAllTransactions).not.toHaveBeenCalled();

    const foreignAccount = await createDb().query.account.findFirst({
      where: { id: foreignTellerAccountId },
    });
    expect(foreignAccount).toMatchObject({
      institution_connection_id: foreignTellerConnectionId,
      user_id: userB,
      value: "200.0000",
    });
  });

  it("binds EnableBanking duplicate provider IDs to the exact owned local account", async () => {
    clientMocks.enableBankingGetAccountTransactions.mockResolvedValue([
      {
        booking_date: "2026-08-14",
        credit_debit_indicator: "CRDT",
        remittance_information: ["Owned EnableBanking transaction"],
        transaction_amount: { amount: "23.45", currency: "EUR" },
        transaction_id: "enablebanking-transaction",
      },
    ]);
    const enableBanking = new EnableBankingProvider();

    const transactions = await enableBanking.getTransactions({
      accountId: "duplicate-enablebanking-account",
      guildersAccountId: ownerEnableBankingAccountId,
      institutionConnectionId: ownerEnableBankingConnectionId,
      userId: userA,
    });

    expect(clientMocks.enableBankingGetAccountTransactions).toHaveBeenCalledWith({
      accountId: "duplicate-enablebanking-account",
      fetchAll: true,
    });
    expect(transactions).toHaveLength(1);
    expect(transactions[0]?.account_id).toBe(ownerEnableBankingAccountId);

    clientMocks.enableBankingGetAccountTransactions.mockClear();
    await expect(
      enableBanking.getTransactions({
        accountId: "duplicate-enablebanking-account",
        guildersAccountId: foreignEnableBankingAccountId,
        institutionConnectionId: foreignEnableBankingConnectionId,
        userId: userA,
      }),
    ).rejects.toThrow("Account not found");
    expect(clientMocks.enableBankingGetAccountTransactions).not.toHaveBeenCalled();

    const foreignAccount = await createDb().query.account.findFirst({
      where: { id: foreignEnableBankingAccountId },
    });
    expect(foreignAccount).toMatchObject({
      institution_connection_id: foreignEnableBankingConnectionId,
      user_id: userB,
      value: "400.0000",
    });
  });
});
