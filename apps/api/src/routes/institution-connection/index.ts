import { and, eq } from "drizzle-orm";
import { Elysia, status, t } from "elysia";

import {
  institutionConnection,
  selectInstitutionConnectionSchema,
} from "../../db/schema/institution-connections";
import { institution } from "../../db/schema/institutions";
import { providerConnection } from "../../db/schema/provider-connections";
import { authPlugin } from "../../middleware/auth";
import { errorSchema } from "../../utils/error";
import {
  institutionConnectionIdParamSchema,
  institutionConnectionWithRelationsSchema,
} from "./types";

export const institutionConnectionRoutes = new Elysia({
  prefix: "/institution-connection",
  detail: {
    tags: ["Institution Connections"],
    security: [{ apiKeyAuth: [] }, { bearerAuth: [] }],
  },
})
  .use(authPlugin)
  .model({
    InstitutionConnection: selectInstitutionConnectionSchema,
  })
  .get(
    "",
    async ({ user, db }) => {
      const connections = await db
        .select({
          institutionConnection,
          institution,
          provider_connection: {
            id: providerConnection.id,
            created_at: providerConnection.created_at,
            provider_id: providerConnection.provider_id,
            updated_at: providerConnection.updated_at,
          },
        })
        .from(institutionConnection)
        .innerJoin(institution, eq(institutionConnection.institution_id, institution.id))
        .innerJoin(
          providerConnection,
          and(
            eq(institutionConnection.provider_connection_id, providerConnection.id),
            eq(providerConnection.user_id, user.id),
          ),
        );

      return connections.map((connection) => ({
        id: connection.institutionConnection.id,
        institution_id: connection.institutionConnection.institution_id,
        provider_connection_id: connection.institutionConnection.provider_connection_id,
        connection_id: connection.institutionConnection.connection_id,
        broken: connection.institutionConnection.broken,
        created_at: connection.institutionConnection.created_at,
        institution: connection.institution,
        provider_connection: connection.provider_connection,
      }));
    },
    {
      auth: true,
      response: t.Array(institutionConnectionWithRelationsSchema),
      detail: {
        summary: "Get all institution connections",
        description:
          "Retrieve all institution connections for the authenticated user with institution and provider details",
      },
    },
  )
  .get(
    "/:id",
    async ({ params, user, db }) => {
      const [result] = await db
        .select({
          institutionConnection,
          institution,
          provider_connection: {
            id: providerConnection.id,
            created_at: providerConnection.created_at,
            provider_id: providerConnection.provider_id,
            updated_at: providerConnection.updated_at,
          },
        })
        .from(institutionConnection)
        .innerJoin(institution, eq(institutionConnection.institution_id, institution.id))
        .innerJoin(
          providerConnection,
          and(
            eq(institutionConnection.provider_connection_id, providerConnection.id),
            eq(providerConnection.user_id, user.id),
          ),
        )
        .where(eq(institutionConnection.id, params.id));

      if (!result) {
        return status(404, { error: "Institution connection not found" });
      }

      return {
        id: result.institutionConnection.id,
        institution_id: result.institutionConnection.institution_id,
        provider_connection_id: result.institutionConnection.provider_connection_id,
        connection_id: result.institutionConnection.connection_id,
        broken: result.institutionConnection.broken,
        created_at: result.institutionConnection.created_at,
        institution: result.institution,
        provider_connection: result.provider_connection,
      };
    },
    {
      auth: true,
      params: institutionConnectionIdParamSchema,
      response: {
        200: institutionConnectionWithRelationsSchema,
        404: errorSchema,
      },
      detail: {
        summary: "Get institution connection by ID",
        description: "Retrieve a specific institution connection by its ID with details",
      },
    },
  );
