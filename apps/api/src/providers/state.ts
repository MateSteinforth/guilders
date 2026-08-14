import { lte, sql } from "drizzle-orm";

import {
  providerAuthorizationAttempt,
  type ProviderAuthorizationAttempt,
} from "../db/schema/provider-authorization-attempts";
import { findOwnedInstitutionConnection } from "../lib/connection-ownership";
import { createDb, type Database } from "../lib/db";
import type { ProviderName } from "./types";

export const PROVIDER_AUTHORIZATION_STATE_TTL_MS = 10 * 60 * 1000;

const STATE_VERSION = 1;
const MAX_CLOCK_SKEW_MS = 30 * 1000;

export type ProviderAuthorizationOperation = "connect" | "reconnect" | "refresh";

type StateClaims = {
  v: typeof STATE_VERSION;
  jti: string;
  iat: number;
  exp: number;
};

export type CreateProviderAuthorizationState = {
  providerId: number;
  providerName: ProviderName;
  operation: ProviderAuthorizationOperation;
  userId: string;
  institutionId: number;
  sessionId: string;
  institutionConnectionId?: number;
};

export type ConsumeProviderAuthorizationState = {
  providerName: ProviderName;
  userId: string;
  sessionId: string;
};

type StateOptions = {
  db?: Database;
  now?: Date;
};

function toBase64Url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = (4 - (base64.length % 4)) % 4;
  return atob(base64 + "=".repeat(padding));
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signClaims(claims: StateClaims, secret: string): Promise<string> {
  const payload = toBase64Url(JSON.stringify(claims));
  const key = await getHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const signatureHex = Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${payload}.${signatureHex}`;
}

function parseClaims(value: unknown): StateClaims | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).toSorted().join(",") !== "exp,iat,jti,v" ||
    record.v !== STATE_VERSION ||
    typeof record.jti !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.jti) ||
    !Number.isSafeInteger(record.iat) ||
    !Number.isSafeInteger(record.exp)
  ) {
    return null;
  }

  return record as StateClaims;
}

async function verifyClaims(token: string, secret: string): Promise<StateClaims | null> {
  const segments = token.split(".");
  if (segments.length !== 2) return null;
  const [payload, signatureHex] = segments;
  if (!payload || !signatureHex || !/^[0-9a-f]{64}$/i.test(signatureHex)) return null;

  const key = await getHmacKey(secret);
  const signature = new Uint8Array(
    (signatureHex.match(/.{2}/g) ?? []).map((hex) => Number.parseInt(hex, 16)),
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    new TextEncoder().encode(payload),
  );
  if (!valid) return null;

  try {
    return parseClaims(JSON.parse(fromBase64Url(payload)));
  } catch {
    return null;
  }
}

export async function createProviderAuthorizationState(
  input: CreateProviderAuthorizationState,
  secret: string,
  options: StateOptions = {},
): Promise<string> {
  const db = options.db ?? createDb();
  const now = options.now ?? new Date();

  const activeSession = await db.query.session.findFirst({
    where: {
      id: input.sessionId,
      userId: input.userId,
      expiresAt: { gt: now },
    },
  });
  if (!activeSession) throw new Error("Active provider authorization session required");

  const providerRecord = await db.query.provider.findFirst({
    where: { id: input.providerId, name: input.providerName },
  });
  const institutionRecord = await db.query.institution.findFirst({
    where: { id: input.institutionId, provider_id: input.providerId },
  });
  if (!providerRecord || !institutionRecord) {
    throw new Error("Invalid provider authorization context");
  }

  const targetId = input.institutionConnectionId;
  if (input.operation === "connect") {
    if (targetId !== undefined) throw new Error("Connect state cannot have a target connection");
  } else {
    if (targetId === undefined)
      throw new Error("Reauthorization state requires a target connection");
    const target = await findOwnedInstitutionConnection(db, {
      institutionConnectionId: targetId,
      providerId: input.providerId,
      userId: input.userId,
    });
    if (!target || target.institution.id !== input.institutionId) {
      throw new Error("Invalid provider authorization target");
    }
  }

  const expiresAt = new Date(
    Math.min(
      now.getTime() + PROVIDER_AUTHORIZATION_STATE_TTL_MS,
      activeSession.expiresAt.getTime(),
    ),
  );
  if (expiresAt <= now) throw new Error("Provider authorization session expires too soon");

  await db
    .delete(providerAuthorizationAttempt)
    .where(lte(providerAuthorizationAttempt.expires_at, now));

  const claims: StateClaims = {
    v: STATE_VERSION,
    jti: crypto.randomUUID(),
    iat: now.getTime(),
    exp: expiresAt.getTime(),
  };

  await db.insert(providerAuthorizationAttempt).values({
    jti: claims.jti,
    issued_at: now,
    expires_at: expiresAt,
    provider_id: input.providerId,
    operation: input.operation,
    user_id: input.userId,
    institution_id: input.institutionId,
    session_id: input.sessionId,
    institution_connection_id: targetId,
  });

  return signClaims(claims, secret);
}

function resultRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

export async function consumeProviderAuthorizationState(
  token: string,
  secret: string,
  expected: ConsumeProviderAuthorizationState,
  options: StateOptions = {},
): Promise<ProviderAuthorizationAttempt | null> {
  const claims = await verifyClaims(token, secret);
  if (!claims) return null;

  const db = options.db ?? createDb();
  const now = options.now ?? new Date();
  if (
    claims.iat > now.getTime() + MAX_CLOCK_SKEW_MS ||
    claims.exp <= now.getTime() ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > PROVIDER_AUTHORIZATION_STATE_TTL_MS
  ) {
    return null;
  }

  const issuedAt = new Date(claims.iat);
  const expiresAt = new Date(claims.exp);
  const consumeResult = await db.execute(sql`
    delete from "provider_authorization_attempt" as attempt
    using "session" as auth_session, "provider" as expected_provider, "institution" as expected_institution
    where attempt.jti = ${claims.jti}
      and attempt.issued_at = ${issuedAt}
      and attempt.expires_at = ${expiresAt}
      and attempt.issued_at <= ${new Date(now.getTime() + MAX_CLOCK_SKEW_MS)}
      and attempt.expires_at > ${now}
      and attempt.session_id = ${expected.sessionId}
      and attempt.user_id = ${expected.userId}
      and auth_session.id = attempt.session_id
      and auth_session.user_id = attempt.user_id
      and auth_session.expires_at > ${now}
      and expected_provider.id = attempt.provider_id
      and expected_provider.name = ${expected.providerName}
      and expected_institution.id = attempt.institution_id
      and expected_institution.provider_id = attempt.provider_id
      and (
        (attempt.operation = 'connect' and attempt.institution_connection_id is null)
        or
        (
          attempt.operation in ('reconnect', 'refresh')
          and exists (
            select 1
            from "institution_connection" as target_connection
            inner join "provider_connection" as target_provider_connection
              on target_provider_connection.id = target_connection.provider_connection_id
            inner join "institution" as target_institution
              on target_institution.id = target_connection.institution_id
            where target_connection.id = attempt.institution_connection_id
              and target_connection.institution_id = attempt.institution_id
              and target_provider_connection.user_id = attempt.user_id
              and target_provider_connection.provider_id = attempt.provider_id
              and target_institution.provider_id = attempt.provider_id
          )
        )
      )
    returning attempt.*
  `);

  const [consumed] = resultRows<ProviderAuthorizationAttempt>(consumeResult);
  if (!consumed) return null;

  return consumed;
}
