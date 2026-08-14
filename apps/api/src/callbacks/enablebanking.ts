import { and, eq } from "drizzle-orm";

import { institutionConnection } from "../db/schema/institution-connections";
import { providerConnection } from "../db/schema/provider-connections";
import { createAuth } from "../lib/auth";
import { createDb } from "../lib/db";
import { EnableBankingClient } from "../providers/enablebanking/client";
import { consumeProviderAuthorizationState } from "../providers/state";
import type { EnableBankingWebhookEvent } from "../queues/types";
import { errorResponse, successResponse } from "./template";

export async function handleEnableBankingCallback(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const code = url.searchParams.get("code");
  const stateParam = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  if (!stateParam || (!code && !error)) {
    console.error("[EnableBanking callback] Missing code or state");
    return errorResponse("Missing required parameters. Please try again.");
  }

  const secret = process.env.GUILDERS_SECRET;
  if (!secret) {
    console.error("[EnableBanking callback] Missing GUILDERS_SECRET");
    return errorResponse("Server configuration error. Please try again later.");
  }

  const db = createDb();
  const callbackSession = await createAuth(db).api.getSession({ headers: request.headers });
  if (!callbackSession) {
    console.error("[EnableBanking callback] Missing callback session");
    return errorResponse("Invalid connection state. Please try again.");
  }

  const state = await consumeProviderAuthorizationState(
    stateParam,
    secret,
    {
      providerName: "EnableBanking",
      userId: callbackSession.user.id,
      sessionId: callbackSession.session.id,
    },
    { db },
  );
  if (!state) {
    console.error("[EnableBanking callback] Invalid, expired, or consumed state");
    return errorResponse("Invalid connection state. Please try again.");
  }

  if (error) {
    console.error("[EnableBanking callback] Authorization failed", {
      provider: "EnableBanking",
      operation: state.operation,
    });
    return errorResponse("Bank authorization was cancelled or failed. Please try again.");
  }

  try {
    const providerRecord = await db.query.provider.findFirst({
      where: { id: state.provider_id, name: "EnableBanking" },
    });
    if (!providerRecord) return errorResponse("Provider configuration error.");

    let providerConn = await db.query.providerConnection.findFirst({
      where: {
        provider_id: providerRecord.id,
        user_id: state.user_id,
      },
    });

    if (providerConn) {
      await db
        .update(providerConnection)
        .set({ updated_at: new Date() })
        .where(eq(providerConnection.id, providerConn.id));
    } else {
      const [created] = await db
        .insert(providerConnection)
        .values({
          provider_id: providerRecord.id,
          user_id: state.user_id,
        })
        .returning();
      providerConn = created;
    }

    if (!providerConn) return errorResponse("Failed to establish connection.");

    const clientId = process.env.ENABLEBANKING_CLIENT_ID;
    const privateKey = process.env.ENABLEBANKING_CLIENT_PRIVATE_KEY;
    if (!clientId || !privateKey) return errorResponse("Provider configuration error.");

    const enableBankingClient = new EnableBankingClient(clientId, privateKey);
    const providerSession = await enableBankingClient.authorizeSession(code!);

    let completedConnection;
    if (state.operation === "connect") {
      const existingConnection = await db.query.institutionConnection.findFirst({
        where: {
          institution_id: state.institution_id,
          provider_connection_id: providerConn.id,
        },
      });
      if (existingConnection) return errorResponse("Connection already exists. Please reconnect.");

      const [created] = await db
        .insert(institutionConnection)
        .values({
          institution_id: state.institution_id,
          provider_connection_id: providerConn.id,
          provider_id: state.provider_id,
          user_id: state.user_id,
          connection_id: providerSession.session_id,
        })
        .returning();
      completedConnection = created;
    } else if (state.institution_connection_id) {
      const [updated] = await db
        .update(institutionConnection)
        .set({ connection_id: providerSession.session_id, broken: false })
        .where(
          and(
            eq(institutionConnection.id, state.institution_connection_id),
            eq(institutionConnection.institution_id, state.institution_id),
            eq(institutionConnection.provider_connection_id, providerConn.id),
          ),
        )
        .returning();
      completedConnection = updated;
    }

    if (!completedConnection) return errorResponse("Failed to create connection.");

    const isReconnect = state.operation !== "connect";
    const event: EnableBankingWebhookEvent = {
      source: "enablebanking",
      eventType: "CONNECTION_CREATED",
      payload: {
        userId: state.user_id,
        institutionConnectionId: completedConnection.id,
      },
    };

    await env.WEBHOOK_QUEUE.send(event);
    console.log(`[EnableBanking callback] enqueued CONNECTION_CREATED`, {
      institutionConnectionId: completedConnection.id,
      isReconnect,
    });

    return successResponse("Successfully connected your bank account!");
  } catch (callbackError) {
    console.error("[EnableBanking callback] Unexpected error:", callbackError);
    return errorResponse("An unexpected error occurred. Please try again later.");
  }
}
