import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

import { session, user } from "./auth";
import { institutionConnection } from "./institution-connections";
import { institution } from "./institutions";
import { provider } from "./providers";

export const providerAuthorizationAttempt = pgTable(
  "provider_authorization_attempt",
  {
    jti: text("jti").primaryKey(),
    issued_at: timestamp("issued_at").notNull(),
    expires_at: timestamp("expires_at").notNull(),
    provider_id: integer("provider_id")
      .notNull()
      .references(() => provider.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    operation: varchar("operation", { length: 16 }).notNull(),
    user_id: text("user_id")
      .notNull()
      .references(() => user.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    institution_id: integer("institution_id")
      .notNull()
      .references(() => institution.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    session_id: text("session_id")
      .notNull()
      .references(() => session.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    institution_connection_id: integer("institution_connection_id").references(
      () => institutionConnection.id,
      {
        onDelete: "cascade",
        onUpdate: "cascade",
      },
    ),
  },
  (table) => [
    index("provider_authorization_attempt_expiry_idx").on(table.expires_at),
    index("provider_authorization_attempt_session_idx").on(table.session_id),
    index("provider_authorization_attempt_user_idx").on(table.user_id),
    check(
      "provider_authorization_attempt_operation_check",
      sql`${table.operation} in ('connect', 'reconnect', 'refresh')`,
    ),
    check(
      "provider_authorization_attempt_target_check",
      sql`(${table.operation} = 'connect' and ${table.institution_connection_id} is null)
        or
        (${table.operation} in ('reconnect', 'refresh') and ${table.institution_connection_id} is not null)`,
    ),
    check(
      "provider_authorization_attempt_expiry_check",
      sql`${table.expires_at} > ${table.issued_at}`,
    ),
  ],
);

export type ProviderAuthorizationAttempt = typeof providerAuthorizationAttempt.$inferSelect;
