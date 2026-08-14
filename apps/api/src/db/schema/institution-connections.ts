import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  serial,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-orm/typebox-legacy";

import { institution } from "./institutions";
import { providerConnection } from "./provider-connections";

export const institutionConnection = pgTable(
  "institution_connection",
  {
    id: serial("id").primaryKey(),
    broken: boolean("broken").notNull().default(false),
    connection_id: varchar("connection_id", { length: 255 }),
    created_at: timestamp("created_at").notNull().defaultNow(),
    institution_id: integer("institution_id").notNull(),
    provider_connection_id: integer("provider_connection_id").notNull(),
    provider_id: integer("provider_id").notNull(),
    user_id: varchar("user_id", { length: 255 }).notNull(),
  },
  (table) => [
    index("institution_connection_id_idx").on(table.id),
    index("institution_connection_institution_idx").on(table.institution_id),
    index("institution_connection_provider_idx").on(table.provider_connection_id),
    uniqueIndex("institution_connection_connection_id_idx").on(table.connection_id),
    uniqueIndex("institution_connection_id_user_unique_idx").on(table.id, table.user_id),
    foreignKey({
      columns: [table.institution_id, table.provider_id],
      foreignColumns: [institution.id, institution.provider_id],
      name: "institution_connection_institution_provider_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.provider_connection_id, table.user_id, table.provider_id],
      foreignColumns: [
        providerConnection.id,
        providerConnection.user_id,
        providerConnection.provider_id,
      ],
      name: "institution_connection_provider_owner_fkey",
    }).onDelete("cascade"),
  ],
);

export type InstitutionConnection = typeof institutionConnection.$inferSelect;
export type InsertInstitutionConnection = typeof institutionConnection.$inferInsert;

export const selectInstitutionConnectionSchema = createSelectSchema(institutionConnection);
export const insertInstitutionConnectionSchema = createInsertSchema(institutionConnection);
