import { AccountSubtypeEnum, AccountTypeEnum } from "../../db/schema/enums";
import type { InsertTransaction } from "../../db/schema/transactions";
import {
  findOwnedInstitutionConnection,
  findOwnedSyncedAccount,
} from "../../lib/connection-ownership";
import { createDb } from "../../lib/db";
import { createProviderAuthorizationState } from "../state";
import type {
  AccountParams,
  ConnectionParams,
  ConnectResult,
  DeregisterUserResult,
  IProvider,
  ProviderAccount,
  ProviderInstitution,
  ProviderName,
  RefreshConnectionParams,
  RefreshConnectionResult,
  RegisterUserResult,
  TransactionParams,
} from "../types";
import * as client from "./client";
import type { TellerAccount } from "./types";

function mapTellerAccountType(account: TellerAccount): {
  type: (typeof AccountTypeEnum)[keyof typeof AccountTypeEnum];
  subtype: (typeof AccountSubtypeEnum)[keyof typeof AccountSubtypeEnum];
} {
  if (account.type === "credit") {
    return { type: AccountTypeEnum.liability, subtype: AccountSubtypeEnum.creditcard };
  }

  switch (account.subtype) {
    case "checking":
    case "savings":
    case "money_market":
    case "certificate_of_deposit":
    case "treasury":
    case "sweep":
      return { type: AccountTypeEnum.asset, subtype: AccountSubtypeEnum.depository };
    default:
      return { type: AccountTypeEnum.asset, subtype: AccountSubtypeEnum.depository };
  }
}

export class TellerProvider implements IProvider {
  readonly name: ProviderName = "Teller";
  readonly enabled = true;

  async getInstitutions(): Promise<ProviderInstitution[]> {
    if (!client.getTellerConfig()) return [];
    const institutions = await client.listInstitutions();

    return institutions.map((inst) => ({
      name: inst.name,
      logo_url: `https://teller.io/images/banks/${inst.id}.jpg`,
      provider_institution_id: inst.id,
      enabled: true,
      country: "US",
    }));
  }

  async registerUser(_userId: string): Promise<RegisterUserResult> {
    return { success: true, data: { userId: _userId, userSecret: _userId } };
  }

  async deregisterUser(
    userId: string,
    options?: { userSecret?: string; connectionIds?: string[] },
  ): Promise<DeregisterUserResult> {
    const secret = options?.userSecret;
    if (secret) {
      try {
        await client.deleteEnrollment(secret);
      } catch (error) {
        console.error("[Teller] Failed to delete enrollment:", error);
        return { success: false, error: "Failed to delete enrollment" };
      }
      return { success: true };
    }

    const db = createDb();
    const providerRecord = await db.query.provider.findFirst({
      where: { name: this.name },
    });
    if (!providerRecord) return { success: false, error: "Provider not found" };

    const providerConn = await db.query.providerConnection.findFirst({
      where: { user_id: userId, provider_id: providerRecord.id },
    });
    if (!providerConn?.secret) return { success: true };

    try {
      await client.deleteEnrollment(providerConn.secret);
    } catch (error) {
      console.error("[Teller] Failed to delete enrollment:", error);
    }

    return { success: true };
  }

  async connect(params: ConnectionParams): Promise<ConnectResult> {
    const config = client.getTellerConfig();
    if (!config) return { success: false, error: "Teller is not configured." };
    const db = createDb();

    try {
      const inst = await db.query.institution.findFirst({
        where: { id: params.institutionId },
      });
      if (!inst) return { success: false, error: "Institution not found" };

      const backendUrl =
        process.env.NODE_ENV === "development" ? process.env.NGROK_URL : process.env.BACKEND_URL;
      if (!backendUrl) return { success: false, error: "BACKEND_URL not configured" };

      const secret = process.env.GUILDERS_SECRET;
      if (!secret)
        return {
          success: false,
          error: "Provider connections are not configured (GUILDERS_SECRET).",
        };

      const state = await createProviderAuthorizationState(
        {
          providerId: params.providerId,
          providerName: this.name,
          operation: params.operation,
          userId: params.userId,
          institutionId: params.institutionId,
          sessionId: params.sessionId,
          institutionConnectionId: params.institutionConnectionId,
        },
        secret,
      );

      const connectUrl = new URL(`https://teller.io/connect/${config.applicationId}`);
      connectUrl.searchParams.set("environment", config.environment);
      connectUrl.searchParams.set("institution", inst.provider_institution_id);
      connectUrl.searchParams.set("callback", `${backendUrl}/callback/providers/teller`);

      return {
        success: true,
        data: {
          redirectURI: connectUrl.toString(),
          type: "popup",
          authorizationState: state,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  async reconnect(params: ConnectionParams): Promise<ConnectResult> {
    const config = client.getTellerConfig();
    if (!config) return { success: false, error: "Teller is not configured." };

    try {
      if (!params.connectionId) return { success: false, error: "connectionId required" };

      const backendUrl =
        process.env.NODE_ENV === "development" ? process.env.NGROK_URL : process.env.BACKEND_URL;
      if (!backendUrl) return { success: false, error: "BACKEND_URL not configured" };

      const secret = process.env.GUILDERS_SECRET;
      if (!secret)
        return {
          success: false,
          error: "Provider connections are not configured (GUILDERS_SECRET).",
        };

      const state = await createProviderAuthorizationState(
        {
          providerId: params.providerId,
          providerName: this.name,
          operation: params.operation,
          userId: params.userId,
          institutionId: params.institutionId,
          sessionId: params.sessionId,
          institutionConnectionId: params.institutionConnectionId,
        },
        secret,
      );

      const connectUrl = new URL(`https://teller.io/connect/${config.applicationId}`);
      connectUrl.searchParams.set("environment", config.environment);
      connectUrl.searchParams.set("enrollment_id", params.connectionId);
      connectUrl.searchParams.set("callback", `${backendUrl}/callback/providers/teller`);

      return {
        success: true,
        data: {
          redirectURI: connectUrl.toString(),
          type: "popup",
          authorizationState: state,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  async refreshConnection(params: RefreshConnectionParams): Promise<RefreshConnectionResult> {
    const config = client.getTellerConfig();
    if (!config) return { success: false, error: "Teller is not configured." };
    const db = createDb();

    try {
      const instConn = await findOwnedInstitutionConnection(db, {
        institutionConnectionId: params.institutionConnectionId,
        userId: params.userId,
        providerId: params.providerId,
        institutionId: params.institutionId,
      });
      if (
        !instConn?.providerConnection ||
        instConn.institutionConnection.connection_id !== params.connectionId
      ) {
        return { success: false, error: "Connection not found" };
      }

      const backendUrl =
        process.env.NODE_ENV === "development" ? process.env.NGROK_URL : process.env.BACKEND_URL;
      if (!backendUrl) return { success: false, error: "BACKEND_URL not configured" };

      const secret = process.env.GUILDERS_SECRET;
      if (!secret)
        return {
          success: false,
          error: "Provider connections are not configured (GUILDERS_SECRET).",
        };

      const state = await createProviderAuthorizationState(
        {
          providerId: params.providerId,
          providerName: this.name,
          operation: params.operation,
          userId: params.userId,
          institutionId: params.institutionId,
          sessionId: params.sessionId,
          institutionConnectionId: params.institutionConnectionId,
        },
        secret,
      );

      const connectUrl = new URL(`https://teller.io/connect/${config.applicationId}`);
      connectUrl.searchParams.set("environment", config.environment);
      connectUrl.searchParams.set("enrollment_id", params.connectionId);
      connectUrl.searchParams.set("callback", `${backendUrl}/callback/providers/teller`);

      return {
        success: true,
        data: {
          redirectURI: connectUrl.toString(),
          type: "popup",
          authorizationState: state,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Failed to refresh Teller connection",
      };
    }
  }

  async getAccounts(params: AccountParams): Promise<ProviderAccount[]> {
    const db = createDb();

    const connectionContext = await findOwnedInstitutionConnection(db, {
      institutionConnectionId: params.connectionId,
      userId: params.userId,
    });
    if (
      !connectionContext?.providerConnection.secret ||
      connectionContext.provider.name !== this.name
    ) {
      throw new Error("Connection or access token not found");
    }

    const accessToken = connectionContext.providerConnection.secret;
    const tellerAccounts = await client.listAccounts(accessToken);

    const accounts: ProviderAccount[] = [];
    for (const ta of tellerAccounts) {
      const mapped = mapTellerAccountType(ta);

      let value = "0";
      if (ta.links.balances) {
        try {
          const balance = await client.getAccountBalances(accessToken, ta.id);
          value = balance.available ?? balance.ledger ?? "0";
        } catch {
          // Balance endpoint may not be available for all accounts
        }
      }

      accounts.push({
        user_id: params.userId,
        name: ta.name,
        type: mapped.type,
        subtype: mapped.subtype,
        value,
        currency: ta.currency,
        institution_connection_id: params.connectionId,
        provider_account_id: ta.id,
        image: connectionContext.institution.logo_url,
      });
    }

    return accounts;
  }

  async getTransactions(params: TransactionParams): Promise<InsertTransaction[]> {
    const db = createDb();

    const accountContext = await findOwnedSyncedAccount(db, {
      accountId: params.guildersAccountId,
      userId: params.userId,
    });
    if (
      !accountContext ||
      accountContext.account.provider_account_id !== params.accountId ||
      accountContext.account.institution_connection_id !== params.institutionConnectionId ||
      accountContext.provider.name !== this.name ||
      !accountContext.providerConnection.secret
    ) {
      throw new Error("Account or access token not found");
    }

    const accessToken = accountContext.providerConnection.secret;
    const transactions = await client.listAllTransactions(accessToken, params.accountId);

    return transactions.map((t) => ({
      account_id: accountContext.account.id,
      amount: t.amount,
      currency: accountContext.account.currency,
      timestamp: new Date(t.date),
      description: t.description,
      provider_transaction_id: t.id,
    }));
  }
}
