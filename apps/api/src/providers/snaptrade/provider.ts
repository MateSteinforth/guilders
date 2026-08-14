import { providerConnection } from "../../db/schema/provider-connections";
import type { InsertTransaction } from "../../db/schema/transactions";
import { findOwnedInstitutionConnection } from "../../lib/connection-ownership";
import { createDb } from "../../lib/db";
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
import { getSnapTradeClient } from "./client";

export class SnapTradeProvider implements IProvider {
  readonly name: ProviderName = "SnapTrade";
  readonly enabled = true;

  async getInstitutions(): Promise<ProviderInstitution[]> {
    const client = getSnapTradeClient();
    if (!client) return [];
    const brokerages = await client.referenceData.listAllBrokerages();

    return brokerages.data
      .filter(
        (
          institution,
        ): institution is typeof institution & {
          id: string;
          name: string;
          aws_s3_square_logo_url: string;
          enabled: boolean;
        } =>
          Boolean(
            institution.id &&
            institution.name &&
            institution.aws_s3_square_logo_url &&
            institution.enabled,
          ),
      )
      .map((institution) => ({
        provider_institution_id: institution.id,
        name: institution.name,
        logo_url: institution.aws_s3_square_logo_url,
        enabled: institution.enabled && this.enabled,
        country: null,
      }));
  }

  async registerUser(userId: string): Promise<RegisterUserResult> {
    const client = getSnapTradeClient();
    if (!client) return { success: false, error: "SnapTrade is not configured." };
    try {
      const response = await client.authentication.registerSnapTradeUser({
        userId,
      });

      if (
        !response ||
        response.status !== 200 ||
        !response.data ||
        !response.data.userId ||
        !response.data.userSecret
      ) {
        return { success: false, error: "Failed to register user" };
      }

      return {
        success: true,
        data: {
          userId: response.data.userId,
          userSecret: response.data.userSecret,
        },
      };
    } catch {
      console.error("[SnapTrade] registerUser failed", { userId });
      return { success: false, error: "Failed to register user" };
    }
  }

  async deregisterUser(
    userId: string,
    _options?: { userSecret?: string; connectionIds?: string[] },
  ): Promise<DeregisterUserResult> {
    const client = getSnapTradeClient();
    if (!client) return { success: false, error: "SnapTrade is not configured." };
    try {
      const response = await client.authentication.deleteSnapTradeUser({
        userId,
      });
      if (!response || response.status !== 200) {
        return { success: false, error: "Failed to deregister user" };
      }
      return { success: true };
    } catch {
      return { success: false, error: "Failed to deregister user" };
    }
  }

  async connect(params: ConnectionParams): Promise<ConnectResult> {
    const client = getSnapTradeClient();
    if (!client) return { success: false, error: "SnapTrade is not configured." };
    const db = createDb();
    try {
      const providerRecord = await db.query.provider.findFirst({
        where: { name: this.name },
      });
      if (!providerRecord) return { success: false, error: "Provider not found" };

      const providerConn = await db.query.providerConnection.findFirst({
        where: {
          provider_id: providerRecord.id,
          user_id: params.userId,
        },
      });

      let userSecret = providerConn?.secret;

      if (!userSecret) {
        const registerResult = await this.registerUser(params.userId);
        if (!registerResult.success || !registerResult.data?.userSecret) {
          return {
            success: false,
            error: registerResult.error || "Failed to register user with provider",
          };
        }

        await db.insert(providerConnection).values({
          provider_id: providerRecord.id,
          user_id: params.userId,
          secret: registerResult.data.userSecret,
        });

        userSecret = registerResult.data.userSecret;
      }

      const institutionRecord = await db.query.institution.findFirst({
        where: { id: params.institutionId },
      });
      if (!institutionRecord) {
        return { success: false, error: "Institution not found" };
      }

      const brokerages = await client.referenceData.listAllBrokerages();
      const brokerage = brokerages.data.find(
        (item) => item.id === institutionRecord.provider_institution_id,
      );

      if (!brokerage?.slug) {
        return { success: false, error: "Institution not found" };
      }

      const response = await client.authentication.loginSnapTradeUser({
        userId: params.userId,
        userSecret,
        broker: brokerage.slug,
        reconnect: params.connectionId,
      });

      if (!response.data || !("redirectURI" in response.data) || !response.data.redirectURI) {
        return { success: false, error: "Failed to generate redirect URL" };
      }

      return {
        success: true,
        data: {
          redirectURI: response.data.redirectURI,
          type: "popup",
        },
      };
    } catch {
      console.error("[SnapTrade] connect failed", {
        userId: params.userId,
        institutionId: params.institutionId,
      });
      return {
        success: false,
        error: "Failed to connect",
      };
    }
  }

  async reconnect(params: ConnectionParams): Promise<ConnectResult> {
    return this.connect(params);
  }

  async refreshConnection(params: RefreshConnectionParams): Promise<RefreshConnectionResult> {
    const client = getSnapTradeClient();
    if (!client) return { success: false, error: "SnapTrade is not configured." };
    const db = createDb();

    try {
      const instConn = await findOwnedInstitutionConnection(db, {
        institutionConnectionId: params.institutionConnectionId,
        userId: params.userId,
        providerId: params.providerId,
        institutionId: params.institutionId,
      });
      if (
        !instConn?.providerConnection?.secret ||
        !instConn.institution ||
        instConn.institutionConnection.connection_id !== params.connectionId
      ) {
        return { success: false, error: "Connection not found" };
      }

      const brokerages = await client.referenceData.listAllBrokerages();
      const brokerage = brokerages.data.find(
        (item) => item.id === instConn.institution!.provider_institution_id,
      );

      if (!brokerage?.slug) {
        return { success: false, error: "Brokerage not found" };
      }

      const response = await client.authentication.loginSnapTradeUser({
        userId: instConn.providerConnection.user_id,
        userSecret: instConn.providerConnection.secret,
        broker: brokerage.slug,
        reconnect: params.connectionId,
      });

      if (!response.data || !("redirectURI" in response.data) || !response.data.redirectURI) {
        return { success: false, error: "Failed to generate redirect URL" };
      }

      return {
        success: true,
        data: {
          redirectURI: response.data.redirectURI,
          type: "popup",
        },
      };
    } catch {
      console.error("[SnapTrade] refreshConnection failed", {
        connectionId: params.connectionId,
      });
      return {
        success: false,
        error: "Failed to refresh SnapTrade connection",
      };
    }
  }

  async getAccounts(_params: AccountParams): Promise<ProviderAccount[]> {
    throw new Error(
      "SnapTrade is a brokerage connector — accounts and holdings are synced via webhooks, not pulled through getAccounts",
    );
  }

  async getTransactions(_params: TransactionParams): Promise<InsertTransaction[]> {
    throw new Error(
      "SnapTrade is a brokerage connector — it does not expose traditional transactions. Holdings are synced via webhooks.",
    );
  }
}
