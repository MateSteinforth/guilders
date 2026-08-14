import { and, eq } from "drizzle-orm";

import { account } from "../db/schema/accounts";
import { AccountSubtypeEnum, AccountTypeEnum } from "../db/schema/enums";
import { transaction } from "../db/schema/transactions";
import { getProvider } from "../providers";
import { EnableBankingClient } from "../providers/enablebanking/client";
import { getSnapTradeClient } from "../providers/snaptrade/client";
import * as tellerClient from "../providers/teller/client";
import { PROVIDER_NAMES, type ProviderName } from "../providers/types";
import {
  ConnectionOwnershipError,
  findOwnedInstitutionConnection,
  findOwnedSyncedAccount,
} from "./connection-ownership";
import { createDb } from "./db";
import {
  SYNCED_ACCOUNT_LOCKED_ATTRIBUTES,
  SYNCED_TRANSACTION_LOCKED_ATTRIBUTES,
} from "./locked-attributes";

export async function syncConnectionData(params: {
  providerName: ProviderName;
  userId: string;
  institutionConnectionId: number;
}): Promise<void> {
  const db = createDb();
  const connectionContext = await findOwnedInstitutionConnection(db, params);
  if (!connectionContext || connectionContext.provider.name !== params.providerName) {
    throw new ConnectionOwnershipError();
  }

  switch (params.providerName) {
    case "SnapTrade":
      await syncSnapTradeConnection(params.userId, params.institutionConnectionId);
      break;
    case "EnableBanking":
    case "Teller":
      await syncPullBasedConnection(
        params.providerName,
        params.userId,
        params.institutionConnectionId,
      );
      break;
    default:
      throw new Error(`Unknown provider: ${params.providerName}`);
  }
}

/**
 * Sync a single account: refresh its balance and pull new transactions.
 * This is what the user triggers from the refresh button on an account page.
 */
export async function syncAccountData(params: {
  accountId: number;
  userId: string;
}): Promise<void> {
  const db = createDb();
  const { accountId, userId } = params;

  const accountContext = await findOwnedSyncedAccount(db, params);
  if (!accountContext?.account.provider_account_id) {
    throw new ConnectionOwnershipError();
  }

  const providerName = accountContext.provider.name as ProviderName;
  if (!PROVIDER_NAMES.includes(providerName)) {
    throw new ConnectionOwnershipError();
  }

  const providerAccountId = accountContext.account.provider_account_id;
  const institutionConnectionId = accountContext.institutionConnection.id;

  switch (providerName) {
    case "EnableBanking": {
      const clientId = process.env.ENABLEBANKING_CLIENT_ID;
      const privateKey = process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY;
      if (!clientId || !privateKey) throw new Error("EnableBanking not configured");

      const ebClient = new EnableBankingClient(clientId, privateKey);
      const balances = await ebClient.getAccountBalances(providerAccountId);
      const balance = balances[0];
      if (balance) {
        await db
          .update(account)
          .set({ value: balance.balance_amount.amount, updated_at: new Date() })
          .where(
            and(
              eq(account.id, accountId),
              eq(account.user_id, userId),
              eq(account.institution_connection_id, institutionConnectionId),
            ),
          );
      }
      break;
    }
    case "Teller": {
      const secret = accountContext.providerConnection.secret;
      if (!secret) throw new Error("Teller access token not found");

      try {
        const balance = await tellerClient.getAccountBalances(secret, providerAccountId);
        const value = balance.available ?? balance.ledger ?? null;
        if (value !== null && value !== undefined) {
          await db
            .update(account)
            .set({ value, updated_at: new Date() })
            .where(
              and(
                eq(account.id, accountId),
                eq(account.user_id, userId),
                eq(account.institution_connection_id, institutionConnectionId),
              ),
            );
        }
      } catch {
        // Balance endpoint may not be available for all Teller accounts
      }
      break;
    }
    case "SnapTrade": {
      if (!accountContext.providerConnection.secret) {
        throw new Error("SnapTrade secret not found");
      }

      await syncSnapTradeConnection(userId, institutionConnectionId);
      return;
    }
  }

  const provider = getProvider(providerName);
  const providerTxns = await provider.getTransactions({
    accountId: providerAccountId,
    guildersAccountId: accountId,
    institutionConnectionId,
    userId,
  });

  if (!providerTxns.length) return;

  const existingTxnRows = await db
    .select({ provider_transaction_id: transaction.provider_transaction_id })
    .from(transaction)
    .where(eq(transaction.account_id, accountId));

  const knownIds = new Set(existingTxnRows.map((t) => t.provider_transaction_id).filter(Boolean));

  const newTxns = providerTxns.filter(
    (t) => t.provider_transaction_id && !knownIds.has(t.provider_transaction_id),
  );

  if (newTxns.length) {
    await db.insert(transaction).values(
      newTxns.map((t) => {
        let currency = t.currency;
        if (currency === "RUR") currency = "RUB";
        return {
          ...t,
          account_id: accountId,
          currency,
          locked_attributes: SYNCED_TRANSACTION_LOCKED_ATTRIBUTES,
        };
      }),
    );
  }

  console.log(`[${providerName} sync] account ${accountId} synced`, {
    newTransactions: newTxns.length,
  });
}
/**
 * Sync accounts and transactions for pull-based providers (EnableBanking, Teller).
 * Fetches accounts via the provider, upserts them, then syncs transactions per account.
 */
async function syncPullBasedConnection(
  providerName: ProviderName,
  userId: string,
  institutionConnectionId: number,
): Promise<void> {
  const db = createDb();
  const provider = getProvider(providerName);

  const accounts = await provider.getAccounts({
    userId,
    connectionId: institutionConnectionId,
  });

  if (!accounts.length) {
    console.log(`[${providerName} sync] no accounts found`, { userId, institutionConnectionId });
    return;
  }

  const existingAccounts = await db
    .select({ id: account.id, provider_account_id: account.provider_account_id })
    .from(account)
    .where(
      and(
        eq(account.institution_connection_id, institutionConnectionId),
        eq(account.user_id, userId),
      ),
    );

  const existingByProviderId = new Map(
    existingAccounts
      .filter((a) => a.provider_account_id)
      .map((a) => [a.provider_account_id!, a.id]),
  );

  for (const providerAcc of accounts) {
    if (!providerAcc.provider_account_id) continue;

    let currency = providerAcc.currency;
    if (currency === "RUR") currency = "RUB";

    const existingId = existingByProviderId.get(providerAcc.provider_account_id);

    if (existingId) {
      await db
        .update(account)
        .set({ value: providerAcc.value, currency, updated_at: new Date() })
        .where(
          and(
            eq(account.id, existingId),
            eq(account.user_id, userId),
            eq(account.institution_connection_id, institutionConnectionId),
          ),
        );
    } else {
      const [inserted] = await db
        .insert(account)
        .values({
          ...providerAcc,
          currency,
          institution_connection_id: institutionConnectionId,
          locked_attributes: SYNCED_ACCOUNT_LOCKED_ATTRIBUTES,
          user_id: userId,
        })
        .returning({ id: account.id });
      if (inserted) {
        existingByProviderId.set(providerAcc.provider_account_id, inserted.id);
      }
    }

    const accountId = existingByProviderId.get(providerAcc.provider_account_id);
    if (!accountId) continue;

    try {
      const providerTxns = await provider.getTransactions({
        accountId: providerAcc.provider_account_id,
        guildersAccountId: accountId,
        institutionConnectionId,
        userId,
      });

      if (!providerTxns.length) continue;

      const existingTxnRows = await db
        .select({ provider_transaction_id: transaction.provider_transaction_id })
        .from(transaction)
        .where(eq(transaction.account_id, accountId));

      const knownIds = new Set(
        existingTxnRows.map((t) => t.provider_transaction_id).filter(Boolean),
      );

      const newTxns = providerTxns.filter(
        (t) => t.provider_transaction_id && !knownIds.has(t.provider_transaction_id),
      );

      if (newTxns.length) {
        await db.insert(transaction).values(
          newTxns.map((t) => {
            let txnCurrency = t.currency;
            if (txnCurrency === "RUR") txnCurrency = "RUB";
            return {
              ...t,
              account_id: accountId,
              currency: txnCurrency,
              locked_attributes: SYNCED_TRANSACTION_LOCKED_ATTRIBUTES,
            };
          }),
        );
      }
    } catch (error) {
      console.error(
        `[${providerName} sync] Failed to sync transactions for account:`,
        providerAcc.provider_account_id,
        error,
      );
    }
  }

  console.log(`[${providerName} sync] complete`, {
    userId,
    institutionConnectionId,
    accounts: accounts.length,
  });
}

/**
 * Sync SnapTrade holdings for all accounts under an institution connection.
 * SnapTrade is brokerage-only: it syncs positions + cash, not traditional transactions.
 */
async function syncSnapTradeConnection(
  userId: string,
  institutionConnectionId: number,
): Promise<void> {
  const db = createDb();

  const connectionContext = await findOwnedInstitutionConnection(db, {
    institutionConnectionId,
    userId,
  });
  if (
    !connectionContext?.providerConnection.secret ||
    connectionContext.provider.name !== "SnapTrade"
  ) {
    throw new ConnectionOwnershipError();
  }

  const client = getSnapTradeClient();
  if (!client) {
    throw new Error("SnapTrade is not configured.");
  }

  const snapTradeAccounts = (
    await db.query.account.findMany({
      where: { institution_connection_id: institutionConnectionId, user_id: userId },
    })
  ).filter((accountRecord) => accountRecord.provider_account_id && !accountRecord.parent);
  if (!snapTradeAccounts.length) {
    console.log("[SnapTrade sync] no accounts to sync", { userId, institutionConnectionId });
    return;
  }

  for (const existingAccount of snapTradeAccounts) {
    if (!existingAccount.provider_account_id) continue;

    try {
      const response = await client.accountInformation.getUserHoldings({
        userId,
        userSecret: connectionContext.providerConnection.secret,
        accountId: existingAccount.provider_account_id,
      });

      const snapAccount = response.data?.account;
      if (!snapAccount) continue;

      const totalValue = snapAccount.balance?.total?.amount ?? 0;
      const totalCurrency = snapAccount.balance?.total?.currency?.toUpperCase() ?? "EUR";
      const parentName = snapAccount.institution_name ?? "SnapTrade Account";
      const totalCost =
        response.data?.positions?.reduce(
          (acc, position) => acc + (position.average_purchase_price ?? 0) * (position.units ?? 0),
          0,
        ) ?? totalValue;

      await db
        .update(account)
        .set({
          type: AccountTypeEnum.asset,
          subtype: AccountSubtypeEnum.brokerage,
          name: parentName,
          value: totalValue.toString(),
          currency: totalCurrency,
          cost: totalCost.toString(),
          institution_connection_id: institutionConnectionId,
          provider_account_id: snapAccount.id,
          image: connectionContext.institution.logo_url,
          locked_attributes: SYNCED_ACCOUNT_LOCKED_ATTRIBUTES,
          parent: null,
          updated_at: new Date(),
        })
        .where(
          and(
            eq(account.id, existingAccount.id),
            eq(account.user_id, userId),
            eq(account.institution_connection_id, institutionConnectionId),
          ),
        );

      await db
        .delete(account)
        .where(and(eq(account.parent, existingAccount.id), eq(account.user_id, userId)));

      const positions = response.data?.positions ?? [];
      const positionsValue = positions.reduce((acc, position) => {
        const units = position.units ?? 0;
        const price = position.price ?? 0;
        return acc + price * units;
      }, 0);
      const cashValue = totalValue - positionsValue;

      await db.insert(account).values({
        type: AccountTypeEnum.asset,
        subtype: AccountSubtypeEnum.depository,
        user_id: userId,
        parent: existingAccount.id,
        name: "Cash",
        value: cashValue.toString(),
        cost: cashValue.toString(),
        units: null,
        currency: totalCurrency,
        ticker: null,
        institution_connection_id: institutionConnectionId,
        image: connectionContext.institution.logo_url,
        provider_account_id: null,
        locked_attributes: SYNCED_ACCOUNT_LOCKED_ATTRIBUTES,
      });

      for (const position of positions) {
        const units = position.units ?? 0;
        const price = position.price ?? 0;
        const average = position.average_purchase_price ?? 0;
        const symbol = position.symbol?.symbol;

        await db.insert(account).values({
          type: AccountTypeEnum.asset,
          subtype: AccountSubtypeEnum.stock,
          user_id: userId,
          parent: existingAccount.id,
          name: symbol?.description ?? "Stock",
          value: (price * units).toString(),
          cost: (average * units).toString(),
          units: units.toString(),
          currency: symbol?.currency?.code?.toUpperCase() ?? totalCurrency,
          ticker: symbol?.raw_symbol ?? null,
          institution_connection_id: institutionConnectionId,
          image: symbol?.logo_url ?? null,
          provider_account_id: null,
          locked_attributes: SYNCED_ACCOUNT_LOCKED_ATTRIBUTES,
        });
      }

      const parentValue = cashValue + positionsValue;
      await db
        .update(account)
        .set({ value: parentValue.toString(), updated_at: new Date() })
        .where(
          and(
            eq(account.id, existingAccount.id),
            eq(account.user_id, userId),
            eq(account.institution_connection_id, institutionConnectionId),
          ),
        );
    } catch (error) {
      console.error(
        "[SnapTrade sync] Failed to sync holdings for account:",
        existingAccount.provider_account_id,
        error,
      );
    }
  }

  console.log("[SnapTrade sync] complete", { userId, institutionConnectionId });
}
