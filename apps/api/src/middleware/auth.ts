import { eq } from "drizzle-orm";
import { Elysia } from "elysia";

import { session as sessionTable, user as userTable } from "../db/schema/auth";
import { createAuth } from "../lib/auth";
import { createDb } from "../lib/db";
import {
  isPrincipalRateLimited,
  RATE_LIMIT_PERIOD_SECONDS,
  rateLimitExceededBody,
} from "./rate-limit";

/**
 * Elysia plugin that provides auth macro for protecting routes.
 *
 * When `{ auth: true }` is set on a route:
 * - A per-request `db` connection and `auth` instance are created
 * - Session/bearer credentials take precedence over an API key
 * - `user`, `session`, and `db` are available on the context
 * - Returns 401 if authentication fails
 * - One per-user rate limit is applied after credential verification (returns 429 if exceeded)
 */
export const authPlugin = new Elysia({ name: "auth" }).macro({
  auth: {
    async resolve({ status, set, request: { headers } }) {
      const db = createDb();
      const auth = createAuth(db);
      const sessionHeaders = new Headers(headers);
      sessionHeaders.delete("x-api-key");
      const session = await auth.api.getSession({ headers: sessionHeaders });

      if (session) {
        if (await isPrincipalRateLimited(session.user.id)) {
          set.headers["Retry-After"] = String(RATE_LIMIT_PERIOD_SECONDS);
          return status(429, rateLimitExceededBody);
        }
        return {
          user: session.user,
          session: session.session,
          db,
        };
      }

      const authHeader = headers.get("authorization");
      if (authHeader?.startsWith("Bearer ")) {
        const token = authHeader.slice(7);

        const result = await db
          .select({
            session: sessionTable,
            user: userTable,
          })
          .from(sessionTable)
          .innerJoin(userTable, eq(sessionTable.userId, userTable.id))
          .where(eq(sessionTable.token, token));

        if (result.length > 0 && result[0]) {
          const { session: sess, user } = result[0];

          if (new Date(sess.expiresAt) > new Date()) {
            if (await isPrincipalRateLimited(user.id)) {
              set.headers["Retry-After"] = String(RATE_LIMIT_PERIOD_SECONDS);
              return status(429, rateLimitExceededBody);
            }
            return { user, session: sess, db };
          }
        }
      }

      const apiKeyValue = headers.get("x-api-key");
      if (apiKeyValue) {
        let verification;
        try {
          verification = await auth.api.verifyApiKey({ body: { key: apiKeyValue } });
        } catch {
          return status(401);
        }
        if (!verification.valid || !verification.key) return status(401);

        const [apiKeyUser] = await db
          .select()
          .from(userTable)
          .where(eq(userTable.id, verification.key.referenceId));
        if (!apiKeyUser) return status(401);

        if (await isPrincipalRateLimited(apiKeyUser.id)) {
          set.headers["Retry-After"] = String(RATE_LIMIT_PERIOD_SECONDS);
          return status(429, rateLimitExceededBody);
        }

        const now = new Date();
        const apiKeySession: typeof sessionTable.$inferSelect = {
          id: `api-key:${verification.key.id}`,
          token: "",
          userId: apiKeyUser.id,
          createdAt: new Date(verification.key.createdAt),
          updatedAt: now,
          expiresAt: verification.key.expiresAt
            ? new Date(verification.key.expiresAt)
            : new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
          ipAddress: null,
          userAgent: null,
        };

        return {
          user: apiKeyUser,
          session: apiKeySession,
          db,
        };
      }

      return status(401);
    },
  },
});
