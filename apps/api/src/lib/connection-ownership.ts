import { and, eq } from "drizzle-orm";

import { account } from "../db/schema/accounts";
import { institutionConnection } from "../db/schema/institution-connections";
import { institution } from "../db/schema/institutions";
import { providerConnection } from "../db/schema/provider-connections";
import { provider } from "../db/schema/providers";
import type { Database } from "./db";

export class ConnectionOwnershipError extends Error {
  constructor() {
    super("Account or connection not found");
    this.name = "ConnectionOwnershipError";
  }
}

export async function findOwnedInstitutionConnection(
  db: Database,
  params: {
    institutionConnectionId: number;
    userId: string;
    providerId?: number;
    institutionId?: number;
  },
) {
  const conditions = [
    eq(institutionConnection.id, params.institutionConnectionId),
    eq(providerConnection.user_id, params.userId),
  ];

  if (params.providerId !== undefined) {
    conditions.push(eq(providerConnection.provider_id, params.providerId));
  }
  if (params.institutionId !== undefined) {
    conditions.push(eq(institutionConnection.institution_id, params.institutionId));
  }

  const [result] = await db
    .select({ institutionConnection, institution, providerConnection, provider })
    .from(institutionConnection)
    .innerJoin(
      providerConnection,
      eq(institutionConnection.provider_connection_id, providerConnection.id),
    )
    .innerJoin(
      institution,
      and(
        eq(institutionConnection.institution_id, institution.id),
        eq(institution.provider_id, providerConnection.provider_id),
      ),
    )
    .innerJoin(provider, eq(providerConnection.provider_id, provider.id))
    .where(and(...conditions))
    .limit(1);

  return result ?? null;
}

export async function findOwnedSyncedAccount(
  db: Database,
  params: { accountId: number; userId: string },
) {
  const [result] = await db
    .select({ account, institutionConnection, institution, providerConnection, provider })
    .from(account)
    .innerJoin(
      institutionConnection,
      eq(account.institution_connection_id, institutionConnection.id),
    )
    .innerJoin(
      providerConnection,
      and(
        eq(institutionConnection.provider_connection_id, providerConnection.id),
        eq(providerConnection.user_id, params.userId),
      ),
    )
    .innerJoin(
      institution,
      and(
        eq(institutionConnection.institution_id, institution.id),
        eq(institution.provider_id, providerConnection.provider_id),
      ),
    )
    .innerJoin(provider, eq(providerConnection.provider_id, provider.id))
    .where(and(eq(account.id, params.accountId), eq(account.user_id, params.userId)))
    .limit(1);

  return result ?? null;
}
