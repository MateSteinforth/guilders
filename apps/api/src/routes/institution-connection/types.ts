import { t } from "elysia";

import type { InstitutionConnection as DbInstitutionConnection } from "../../db/schema/institution-connections";
import type { Institution } from "../../db/schema/institutions";
import { providerConnectionSchema, type ProviderConnection } from "../provider-connection/types";

export const institutionConnectionSchema = t.Object({
  id: t.Number(),
  institution_id: t.Number(),
  provider_connection_id: t.Number(),
  connection_id: t.Union([t.String(), t.Null()]),
  broken: t.Boolean(),
  created_at: t.Union([t.String(), t.Date()]),
});

export const institutionConnectionWithRelationsSchema = t.Object({
  ...institutionConnectionSchema.properties,
  institution: t.Object({
    id: t.Number(),
    name: t.String(),
    logo_url: t.String(),
    country: t.Union([t.String(), t.Null()]),
    enabled: t.Boolean(),
  }),
  provider_connection: t.Union([providerConnectionSchema, t.Null()]),
});

export const institutionConnectionIdParamSchema = t.Object({
  id: t.Number(),
});

export type InstitutionConnection = Pick<
  DbInstitutionConnection,
  "broken" | "connection_id" | "created_at" | "id" | "institution_id" | "provider_connection_id"
> & {
  institution: Institution;
  provider_connection: ProviderConnection | null;
};

export type InstitutionConnections = InstitutionConnection[];
