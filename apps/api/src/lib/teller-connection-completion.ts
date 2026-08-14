import { and, eq } from "drizzle-orm";

import { institutionConnection } from "../db/schema/institution-connections";
import { providerConnection } from "../db/schema/provider-connections";
import { consumeProviderAuthorizationState } from "../providers/state";
import type { TellerWebhookEvent } from "../queues/types";
import type { Database } from "./db";

export type TellerCompletionInput = {
  accessToken: string;
  enrollmentId: string;
  stateToken: string;
  userId: string;
  sessionId: string;
};

type TellerCompletionQueue = {
  send(message: TellerWebhookEvent): Promise<void>;
};

export type TellerCompletionResult =
  | { success: true }
  | { success: false; reason: "configuration" | "invalid_state" | "conflict" | "internal" };

export async function completeTellerConnection(
  db: Database,
  queue: TellerCompletionQueue,
  input: TellerCompletionInput,
): Promise<TellerCompletionResult> {
  const secret = process.env.GUILDERS_SECRET;
  if (!secret) {
    console.error("[Teller completion] provider authorization is not configured");
    return { success: false, reason: "configuration" };
  }

  let state;
  try {
    state = await consumeProviderAuthorizationState(
      input.stateToken,
      secret,
      {
        providerName: "Teller",
        userId: input.userId,
        sessionId: input.sessionId,
      },
      { db },
    );
  } catch {
    console.error("[Teller completion] state consumption failed");
    return { success: false, reason: "internal" };
  }

  if (!state) return { success: false, reason: "invalid_state" };

  try {
    const providerRecord = await db.query.provider.findFirst({
      where: { id: state.provider_id, name: "Teller" },
    });
    if (!providerRecord) return { success: false, reason: "configuration" };

    const existingProviderConnection = await db.query.providerConnection.findFirst({
      where: {
        provider_id: providerRecord.id,
        user_id: state.user_id,
      },
    });

    if (state.operation === "connect" && existingProviderConnection) {
      const existingInstitutionConnection = await db.query.institutionConnection.findFirst({
        where: {
          institution_id: state.institution_id,
          provider_connection_id: existingProviderConnection.id,
        },
      });
      if (existingInstitutionConnection) return { success: false, reason: "conflict" };
    }

    const [savedProviderConnection] = await db
      .insert(providerConnection)
      .values({
        provider_id: providerRecord.id,
        user_id: state.user_id,
        secret: input.accessToken,
      })
      .onConflictDoUpdate({
        target: [providerConnection.provider_id, providerConnection.user_id],
        set: { secret: input.accessToken, updated_at: new Date() },
      })
      .returning();

    if (!savedProviderConnection) return { success: false, reason: "internal" };

    let completedConnection;
    if (state.operation === "connect") {
      const [created] = await db
        .insert(institutionConnection)
        .values({
          institution_id: state.institution_id,
          provider_connection_id: savedProviderConnection.id,
          provider_id: state.provider_id,
          user_id: state.user_id,
          connection_id: input.enrollmentId,
        })
        .returning();
      completedConnection = created;
    } else if (state.institution_connection_id) {
      const [updated] = await db
        .update(institutionConnection)
        .set({ connection_id: input.enrollmentId, broken: false })
        .where(
          and(
            eq(institutionConnection.id, state.institution_connection_id),
            eq(institutionConnection.institution_id, state.institution_id),
            eq(institutionConnection.provider_connection_id, savedProviderConnection.id),
          ),
        )
        .returning();
      completedConnection = updated;
    }

    if (!completedConnection) return { success: false, reason: "internal" };

    const isReconnect = state.operation !== "connect";
    const event: TellerWebhookEvent = {
      source: "teller",
      eventType: isReconnect ? "TRANSACTIONS_UPDATED" : "ENROLLMENT_CREATED",
      payload: {
        userId: state.user_id,
        institutionConnectionId: completedConnection.id,
      },
    };
    await queue.send(event);

    console.log("[Teller completion] queued synchronization", {
      eventType: event.eventType,
      userId: state.user_id,
      institutionConnectionId: completedConnection.id,
    });
    return { success: true };
  } catch {
    console.error("[Teller completion] persistence or queue operation failed", {
      operation: state.operation,
      userId: state.user_id,
    });
    return { success: false, reason: "internal" };
  }
}
