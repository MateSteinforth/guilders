import { t } from "elysia";

import type { ProviderConnection as DbProviderConnection } from "../../db/schema/provider-connections";

export const providerConnectionSchema = t.Object({
  id: t.Number(),
  created_at: t.Date(),
  provider_id: t.Number(),
  updated_at: t.Date(),
});

export const publicProviderConnectionColumns = {
  id: true,
  created_at: true,
  provider_id: true,
  updated_at: true,
} as const;

export const providerConnectionIdParamSchema = t.Object({
  id: t.Number(),
});

export type ProviderConnection = Pick<
  DbProviderConnection,
  "id" | "created_at" | "provider_id" | "updated_at"
>;
export type ProviderConnections = ProviderConnection[];
