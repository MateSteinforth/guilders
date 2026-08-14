import type { InsertAccount } from "../db/schema/accounts";
import type { InsertTransaction } from "../db/schema/transactions";

export const PROVIDER_NAMES = ["EnableBanking", "SnapTrade", "Teller"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export const PROVIDERS_REQUIRING_SECRET: readonly ProviderName[] = ["SnapTrade", "Teller"];

export type ProviderInstitution = {
  name: string;
  logo_url: string;
  provider_institution_id: string;
  enabled: boolean;
  country: string | null;
};

export type ConnectionParams = {
  userId: string;
  institutionId: number;
  providerId: number;
  sessionId: string;
  operation: "connect" | "reconnect";
  connectionId?: string;
  institutionConnectionId?: number;
};

export type RefreshConnectionParams = {
  userId: string;
  institutionId: number;
  providerId: number;
  sessionId: string;
  operation: "refresh";
  connectionId: string;
  institutionConnectionId: number;
};

export type AccountParams = {
  userId: string;
  connectionId: number;
};

export type TransactionParams = {
  accountId: string;
  guildersAccountId: number;
  institutionConnectionId: number;
  userId: string;
};

export type ProviderAccount = InsertAccount & {
  user_id: string;
};

export type ConnectResult = {
  success: boolean;
  error?: string;
  data?: {
    redirectURI: string;
    type: "redirect" | "popup";
    authorizationState?: string;
  };
};

export type RegisterUserResult = {
  success: boolean;
  error?: string;
  data?: {
    userId: string;
    userSecret: string;
  };
};

export type DeregisterUserResult = {
  success: boolean;
  error?: string;
};

export type RefreshConnectionResult = {
  success: boolean;
  error?: string;
  data?: {
    redirectURI: string;
    type: "redirect" | "popup";
    authorizationState?: string;
  };
};

/** Optional data so deregister can run without DB (e.g. after user is deleted). */
export type DeregisterUserOptions = {
  userSecret?: string;
  connectionIds?: string[];
};

export interface IProvider {
  readonly name: ProviderName;
  readonly enabled: boolean;
  getInstitutions(): Promise<ProviderInstitution[]>;
  registerUser(userId: string): Promise<RegisterUserResult>;
  deregisterUser(userId: string, options?: DeregisterUserOptions): Promise<DeregisterUserResult>;
  connect(params: ConnectionParams): Promise<ConnectResult>;
  reconnect(params: ConnectionParams): Promise<ConnectResult>;
  refreshConnection(params: RefreshConnectionParams): Promise<RefreshConnectionResult>;
  getAccounts(params: AccountParams): Promise<ProviderAccount[]>;
  getTransactions(params: TransactionParams): Promise<InsertTransaction[]>;
}
