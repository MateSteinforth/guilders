import { env as cfEnv } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { Elysia, status, t } from "elysia";

import { institutionConnection } from "../../db/schema/institution-connections";
import { providerConnection } from "../../db/schema/provider-connections";
import { cleanupInstitutionConnectionDocuments } from "../../lib/cleanup-documents";
import {
  ConnectionOwnershipError,
  findOwnedInstitutionConnection,
  findOwnedSyncedAccount,
} from "../../lib/connection-ownership";
import { syncAccountData } from "../../lib/sync-connection-data";
import { completeTellerConnection } from "../../lib/teller-connection-completion";
import { authPlugin } from "../../middleware/auth";
import { getProvider } from "../../providers";
import type { ProviderName } from "../../providers/types";
import { errorSchema } from "../../utils/error";
import { providerConnectionSchema } from "../provider-connection/types";
import {
  connectionResultSchema,
  createConnectionSchema,
  providerOnlySchema,
  reconnectSchema,
  refreshResultSchema,
  refreshSchema,
  syncSchema,
} from "./types";
import { parseId } from "./utils";

type TellerCompletionBody = {
  access_token: string;
  enrollment_id: string;
  state: string;
};

const TELLER_COMPLETION_ERROR = "Unable to complete Teller connection";
const TELLER_DASHBOARD_ONLY_ERROR = "Teller connections must be completed from the dashboard";
const SESSION_REQUIRED_ERROR = "A browser session is required for provider authorization";
const SENSITIVE_CONNECTION_PATHS = new Set([
  "/api/connections",
  "/api/connections/reconnect",
  "/api/connections/refresh",
  "/api/connections/teller/complete",
]);

function normalizedRequestPath(request: Request): string {
  const path = new URL(request.url).pathname;
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function hasExpectedDashboardOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  const dashboardUrl = process.env.DASHBOARD_URL;
  if (!origin || !dashboardUrl) return false;

  try {
    return origin === new URL(dashboardUrl).origin;
  } catch {
    return false;
  }
}

function parseTellerCompletionBody(body: unknown): TellerCompletionBody | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;

  const record = body as Record<string, unknown>;
  if (Object.keys(record).toSorted().join(",") !== "access_token,enrollment_id,state") {
    return null;
  }

  const accessToken = record.access_token;
  const enrollmentId = record.enrollment_id;
  const state = record.state;
  if (
    typeof accessToken !== "string" ||
    accessToken.length < 1 ||
    accessToken.length > 4096 ||
    typeof enrollmentId !== "string" ||
    enrollmentId.length < 1 ||
    enrollmentId.length > 255 ||
    typeof state !== "string" ||
    state.length < 1 ||
    state.length > 2048
  ) {
    return null;
  }

  return {
    access_token: accessToken,
    enrollment_id: enrollmentId,
    state,
  };
}

export const connectionsRoutes = new Elysia({
  prefix: "/connections",
  detail: {
    tags: ["Connections"],
    security: [{ apiKeyAuth: [] }, { bearerAuth: [] }],
  },
})
  .onRequest(({ request, set }) => {
    if (!SENSITIVE_CONNECTION_PATHS.has(normalizedRequestPath(request))) return;
    set.headers["Cache-Control"] = "no-store";
    set.headers.Pragma = "no-cache";
    set.headers["Referrer-Policy"] = "no-referrer";
    set.headers["X-Content-Type-Options"] = "nosniff";
  })
  .onError(({ code, request, set }) => {
    if (normalizedRequestPath(request) !== "/api/connections/teller/complete") return;
    set.status = code === "PARSE" || code === "VALIDATION" ? 400 : 500;
    return { error: TELLER_COMPLETION_ERROR };
  })
  .use(authPlugin)
  .post(
    "/teller/complete",
    async ({ body, user, session, db, request }) => {
      if (session.id.startsWith("api-key:")) {
        return status(403, { error: SESSION_REQUIRED_ERROR });
      }
      if (!hasExpectedDashboardOrigin(request)) {
        return status(403, { error: TELLER_COMPLETION_ERROR });
      }

      const completion = parseTellerCompletionBody(body);
      if (!completion) return status(400, { error: TELLER_COMPLETION_ERROR });

      const result = await completeTellerConnection(db, cfEnv.WEBHOOK_QUEUE, {
        accessToken: completion.access_token,
        enrollmentId: completion.enrollment_id,
        stateToken: completion.state,
        userId: user.id,
        sessionId: session.id,
      });
      if (!result.success) {
        const responseStatus =
          result.reason === "invalid_state" || result.reason === "conflict" ? 400 : 500;
        return status(responseStatus, { error: TELLER_COMPLETION_ERROR });
      }

      return { success: true as const };
    },
    {
      auth: true,
      body: t.Unknown(),
      response: {
        200: t.Object({ success: t.Literal(true) }),
        400: errorSchema,
        403: errorSchema,
        500: errorSchema,
      },
      detail: {
        hide: true,
        summary: "Complete Teller connection",
        description:
          "Consume a session-bound authorization state and store Teller credentials from an authenticated request body",
      },
    },
  )
  .post(
    "",
    async ({ body, user, session, db, request }) => {
      if (session.id.startsWith("api-key:")) {
        return status(403, { error: SESSION_REQUIRED_ERROR });
      }
      const providerId = parseId(body.provider_id);
      const institutionId = parseId(body.institution_id);
      if (!providerId || !institutionId) {
        return status(400, { error: "Invalid provider_id or institution_id" });
      }

      const providerRecord = await db.query.provider.findFirst({
        where: { id: providerId },
      });
      if (!providerRecord) return status(404, { error: "Provider not found" });

      const institutionRecord = await db.query.institution.findFirst({
        where: { id: institutionId, provider_id: providerId },
      });
      if (!institutionRecord) return status(404, { error: "Institution not found" });
      if (providerRecord.name === "Teller" && !hasExpectedDashboardOrigin(request)) {
        return status(403, { error: TELLER_DASHBOARD_ONLY_ERROR });
      }

      try {
        const provider = getProvider(providerRecord.name as ProviderName);
        const result = await provider.connect({
          userId: user.id,
          institutionId: institutionRecord.id,
          providerId: providerRecord.id,
          sessionId: session.id,
          operation: "connect",
        });

        if (!result.success || !result.data?.redirectURI) {
          console.error("[Connections] create failed", {
            provider: providerRecord.name,
            userId: user.id,
            institutionId: institutionRecord.id,
          });
          return status(500, {
            error: "Failed to create connection",
          });
        }

        return result.data;
      } catch {
        console.error("[Connections] create failed", {
          provider: providerRecord.name,
          userId: user.id,
          institutionId: institutionRecord.id,
        });
        return status(500, {
          error: "Failed to create connection",
        });
      }
    },
    {
      auth: true,
      body: createConnectionSchema,
      response: {
        200: connectionResultSchema,
        400: errorSchema,
        404: errorSchema,
        403: errorSchema,
        500: errorSchema,
      },
      detail: {
        security: [{ bearerAuth: [] }],
        summary: "Create provider connection",
        description: "Start provider connection flow for an institution",
      },
    },
  )
  .post(
    "/reconnect",
    async ({ body, user, session, db, request }) => {
      if (session.id.startsWith("api-key:")) {
        return status(403, { error: SESSION_REQUIRED_ERROR });
      }
      const providerId = parseId(body.provider_id);
      const institutionId = parseId(body.institution_id);
      const accountId = parseId(body.account_id);
      if (!providerId || !institutionId || !accountId) {
        return status(400, {
          error: "Invalid provider_id, institution_id or account_id",
        });
      }

      const providerRecord = await db.query.provider.findFirst({
        where: { id: providerId },
      });
      if (!providerRecord) return status(404, { error: "Provider not found" });

      const institutionRecord = await db.query.institution.findFirst({
        where: { id: institutionId, provider_id: providerId },
      });
      if (!institutionRecord) return status(404, { error: "Institution not found" });
      if (providerRecord.name === "Teller" && !hasExpectedDashboardOrigin(request)) {
        return status(403, { error: TELLER_DASHBOARD_ONLY_ERROR });
      }

      const accountContext = await findOwnedSyncedAccount(db, {
        accountId,
        userId: user.id,
      });
      if (
        !accountContext?.institutionConnection.connection_id ||
        accountContext.provider.id !== providerId ||
        accountContext.institution.id !== institutionId
      ) {
        return status(404, {
          error: "No existing connection found for account",
        });
      }

      try {
        const provider = getProvider(providerRecord.name as ProviderName);
        const result = await provider.reconnect({
          userId: user.id,
          institutionId: institutionRecord.id,
          providerId: providerRecord.id,
          sessionId: session.id,
          operation: "reconnect",
          connectionId: accountContext.institutionConnection.connection_id,
          institutionConnectionId: accountContext.institutionConnection.id,
        });

        if (!result.success || !result.data?.redirectURI) {
          return status(500, {
            error: result.error || "Failed to reconnect connection",
          });
        }

        return result.data;
      } catch (error) {
        return status(500, {
          error: error instanceof Error ? error.message : "Failed to reconnect connection",
        });
      }
    },
    {
      auth: true,
      body: reconnectSchema,
      response: {
        200: connectionResultSchema,
        400: errorSchema,
        404: errorSchema,
        403: errorSchema,
        500: errorSchema,
      },
      detail: {
        security: [{ bearerAuth: [] }],
        summary: "Reconnect provider connection",
        description: "Start provider reconnect flow for an existing account",
      },
    },
  )
  .post(
    "/refresh",
    async ({ body, user, session, db, request }) => {
      if (session.id.startsWith("api-key:")) {
        return status(403, { error: SESSION_REQUIRED_ERROR });
      }
      const providerId = parseId(body.provider_id);
      const institutionConnectionId = parseId(body.connection_id);
      if (!providerId || !institutionConnectionId) {
        return status(400, { error: "Invalid provider_id or connection_id" });
      }

      const providerRecord = await db.query.provider.findFirst({
        where: { id: providerId },
      });
      if (!providerRecord) return status(404, { error: "Provider not found" });
      if (providerRecord.name === "Teller" && !hasExpectedDashboardOrigin(request)) {
        return status(403, { error: TELLER_DASHBOARD_ONLY_ERROR });
      }

      const connectionContext = await findOwnedInstitutionConnection(db, {
        institutionConnectionId,
        providerId,
        userId: user.id,
      });
      if (!connectionContext?.institutionConnection.connection_id) {
        return status(404, { error: "Institution connection not found" });
      }

      try {
        const provider = getProvider(providerRecord.name as ProviderName);
        const result = await provider.refreshConnection({
          userId: user.id,
          institutionId: connectionContext.institution.id,
          providerId: providerRecord.id,
          sessionId: session.id,
          operation: "refresh",
          connectionId: connectionContext.institutionConnection.connection_id,
          institutionConnectionId: connectionContext.institutionConnection.id,
        });
        if (!result.success) {
          return status(500, {
            error: result.error || "Failed to refresh connection",
          });
        }
        return {
          success: true,
          redirectURI: result.data?.redirectURI,
          type: result.data?.type,
          authorizationState: result.data?.authorizationState,
        };
      } catch (error) {
        return status(500, {
          error: error instanceof Error ? error.message : "Failed to refresh connection",
        });
      }
    },
    {
      auth: true,
      body: refreshSchema,
      response: {
        200: refreshResultSchema,
        400: errorSchema,
        404: errorSchema,
        403: errorSchema,
        500: errorSchema,
      },
      detail: {
        security: [{ bearerAuth: [] }],
        summary: "Refresh provider connection",
        description:
          "Trigger provider-side auth refresh. May return a redirectURI for re-authentication.",
      },
    },
  )
  .post(
    "/register",
    async ({ body, user, db }) => {
      const providerId = parseId(body.provider_id);
      if (!providerId) return status(400, { error: "Invalid provider_id" });

      const providerRecord = await db.query.provider.findFirst({
        where: { id: providerId },
      });
      if (!providerRecord) return status(404, { error: "Provider not found" });

      try {
        const provider = getProvider(providerRecord.name as ProviderName);
        const result = await provider.registerUser(user.id);
        if (!result.success || !result.data?.userSecret) {
          console.error("[Connections] register failed", {
            provider: providerRecord.name,
            userId: user.id,
          });
          return status(500, {
            error: "Failed to register with provider",
          });
        }

        const existing = await db.query.providerConnection.findFirst({
          where: { user_id: user.id, provider_id: providerId },
          columns: { id: true },
        });
        const publicFields = {
          id: providerConnection.id,
          created_at: providerConnection.created_at,
          provider_id: providerConnection.provider_id,
          updated_at: providerConnection.updated_at,
        };
        const [savedConnection] = existing
          ? await db
              .update(providerConnection)
              .set({ secret: result.data.userSecret, updated_at: new Date() })
              .where(eq(providerConnection.id, existing.id))
              .returning(publicFields)
          : await db
              .insert(providerConnection)
              .values({
                user_id: user.id,
                provider_id: providerId,
                secret: result.data.userSecret,
              })
              .returning(publicFields);

        if (!savedConnection) {
          console.error("[Connections] register persistence failed", {
            provider: providerRecord.name,
            userId: user.id,
          });
          return status(500, { error: "Failed to register with provider" });
        }

        return savedConnection;
      } catch {
        console.error("[Connections] register failed", {
          provider: providerRecord.name,
          userId: user.id,
        });
        return status(500, { error: "Failed to register with provider" });
      }
    },
    {
      auth: true,
      body: providerOnlySchema,
      response: {
        200: providerConnectionSchema,
        400: errorSchema,
        404: errorSchema,
        500: errorSchema,
      },
      detail: {
        summary: "Register provider user",
        description: "Register the current user and return public connection metadata",
      },
    },
  )
  .post(
    "/deregister",
    async ({ body, user, db }) => {
      const providerId = parseId(body.provider_id);
      if (!providerId) return status(400, { error: "Invalid provider_id" });

      const providerRecord = await db.query.provider.findFirst({
        where: { id: providerId },
      });
      if (!providerRecord) return status(404, { error: "Provider not found" });

      const existing = await db.query.providerConnection.findFirst({
        where: {
          user_id: user.id,
          provider_id: providerId,
        },
      });
      if (!existing) return { success: true };

      try {
        const provider = getProvider(providerRecord.name as ProviderName);
        const result = await provider.deregisterUser(user.id);
        if (!result.success) {
          return status(500, {
            error: result.error || "Failed to deregister provider user",
          });
        }

        const connectionsToDelete = await db.query.institutionConnection.findMany({
          where: { provider_connection_id: existing.id },
        });

        await Promise.all(
          connectionsToDelete.map((c) => cleanupInstitutionConnectionDocuments(db, c.id)),
        );

        await db
          .delete(institutionConnection)
          .where(eq(institutionConnection.provider_connection_id, existing.id));

        await db
          .delete(providerConnection)
          .where(
            and(
              eq(providerConnection.provider_id, providerId),
              eq(providerConnection.user_id, user.id),
            ),
          );

        return { success: true };
      } catch (error) {
        return status(500, {
          error: error instanceof Error ? error.message : "Failed to deregister provider user",
        });
      }
    },
    {
      auth: true,
      body: providerOnlySchema,
      response: {
        200: t.Object({ success: t.Boolean() }),
        400: errorSchema,
        404: errorSchema,
        500: errorSchema,
      },
      detail: {
        summary: "Deregister provider user",
        description: "Remove provider user and local connection records",
      },
    },
  )
  .post(
    "/sync",
    async ({ body, user, db }) => {
      const accountId = parseId(body.account_id);
      if (!accountId) {
        return status(400, { error: "Invalid account_id" });
      }

      const accountRecord = await db.query.account.findFirst({
        where: { id: accountId, user_id: user.id },
      });
      if (!accountRecord?.institution_connection_id) {
        return status(404, { error: "Synced account not found" });
      }

      try {
        await syncAccountData({ accountId, userId: user.id });
        return { success: true };
      } catch (error) {
        if (error instanceof ConnectionOwnershipError) {
          return status(404, { error: "Synced account not found" });
        }
        return status(500, {
          error: error instanceof Error ? error.message : "Failed to sync account data",
        });
      }
    },
    {
      auth: true,
      body: syncSchema,
      response: {
        200: t.Object({ success: t.Boolean() }),
        400: errorSchema,
        404: errorSchema,
        500: errorSchema,
      },
      detail: {
        summary: "Sync account data",
        description: "Pull latest balance and transactions for a single account",
      },
    },
  );
