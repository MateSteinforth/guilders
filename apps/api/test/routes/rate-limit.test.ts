import { makeSignature } from "better-auth/crypto";
import { env as cfEnv } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apikey } from "../../src/db/schema/auth";
import { getAuth } from "../../src/lib/auth";
import { createDb } from "../../src/lib/db";
import { authedFetch, resetTestDb, selfFetch, signUpTestUser, uniqueTestEmail } from "../helpers";

const limitSpy = vi.spyOn(cfEnv.RATE_LIMIT, "limit");

type CreatedApiKey = { id: string; key: string };

async function createApiKey(token: string, name: string): Promise<CreatedApiKey> {
  const response = await authedFetch("/api/auth/api-key/create", token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) {
    throw new Error(`Failed to create API key: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as CreatedApiKey;
}

async function signedSessionCookie(token: string): Promise<string> {
  const context = await getAuth().$context;
  const cookieName = context.authCookies.sessionToken.name;
  const signedToken = `${token}.${await makeSignature(token, context.secret)}`;
  return `${cookieName}=${signedToken}`;
}

describe("verified-principal rate limiting", () => {
  beforeEach(async () => {
    await resetTestDb();
    limitSpy.mockReset().mockResolvedValue({ success: true });
  });

  it("authenticates a valid API key and charges its verified user once", async () => {
    const user = await signUpTestUser(uniqueTestEmail("rate-api-key"));
    const apiKey = await createApiKey(user.token, "integration");

    const response = await selfFetch("/api/account", {
      headers: { "x-api-key": apiKey.key },
    });

    expect(response.status).toBe(200);
    expect(limitSpy).toHaveBeenCalledTimes(1);
    expect(limitSpy).toHaveBeenCalledWith({ key: `user:${user.userId}` });

    const [storedKey] = await createDb().select().from(apikey).where(eq(apikey.id, apiKey.id));
    expect(storedKey?.requestCount).toBe(0);
  });

  it("rejects an invalid API key before allocating a rate-limit bucket", async () => {
    const response = await selfFetch("/api/account", {
      headers: {
        "x-api-key": "gld_invalid-key-material-that-is-long-enough-to-reach-validation_123456789",
      },
    });

    expect(response.status).toBe(401);
    expect(limitSpy).not.toHaveBeenCalled();
  });

  it("keeps rotating bogus API keys in the bearer user bucket until exhaustion", async () => {
    const user = await signUpTestUser(uniqueTestEmail("rate-bearer"));
    limitSpy
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });

    const responses = [];
    for (const suffix of ["one", "two", "three"]) {
      responses.push(
        await selfFetch("/api/account", {
          headers: {
            Authorization: `Bearer ${user.token}`,
            "x-api-key": `attacker-controlled-${suffix}`,
          },
        }),
      );
    }

    expect(responses.map((response) => response.status)).toEqual([200, 200, 429]);
    expect(limitSpy).toHaveBeenCalledTimes(3);
    expect(limitSpy.mock.calls.map(([options]) => options)).toEqual([
      { key: `user:${user.userId}` },
      { key: `user:${user.userId}` },
      { key: `user:${user.userId}` },
    ]);
    expect(responses[2]?.headers.get("Retry-After")).toBe("60");
    await expect(responses[2]?.json()).resolves.toEqual({
      error: "rate_limit_exceeded",
      message: "Too many requests",
    });
  });

  it("keeps a cookie session in the same user bucket despite an extra API-key header", async () => {
    const user = await signUpTestUser(uniqueTestEmail("rate-cookie"));
    const response = await selfFetch("/api/account", {
      headers: {
        Cookie: await signedSessionCookie(user.token),
        "x-api-key": "rotating-bogus-key",
      },
    });

    expect(response.status).toBe(200);
    expect(limitSpy).toHaveBeenCalledOnce();
    expect(limitSpy).toHaveBeenCalledWith({ key: `user:${user.userId}` });
  });

  it("gives a verified bearer session precedence over another users valid API key", async () => {
    const bearerUser = await signUpTestUser(uniqueTestEmail("rate-precedence-bearer"));
    const keyUser = await signUpTestUser(uniqueTestEmail("rate-precedence-key"));
    const apiKey = await createApiKey(keyUser.token, "other-user");

    const response = await selfFetch("/api/account", {
      headers: {
        Authorization: `Bearer ${bearerUser.token}`,
        "x-api-key": apiKey.key,
      },
    });

    expect(response.status).toBe(200);
    expect(limitSpy).toHaveBeenCalledOnce();
    expect(limitSpy).toHaveBeenCalledWith({ key: `user:${bearerUser.userId}` });
  });

  it("shares one principal bucket across multiple API keys for the same user", async () => {
    const firstUser = await signUpTestUser(uniqueTestEmail("rate-shared"));
    const secondUser = await signUpTestUser(uniqueTestEmail("rate-separate"));
    const firstKey = await createApiKey(firstUser.token, "first");
    const secondKey = await createApiKey(firstUser.token, "second");
    const otherKey = await createApiKey(secondUser.token, "other");

    for (const key of [firstKey.key, secondKey.key, otherKey.key]) {
      const response = await selfFetch("/api/account", { headers: { "x-api-key": key } });
      expect(response.status).toBe(200);
    }

    expect(limitSpy.mock.calls.map(([options]) => options)).toEqual([
      { key: `user:${firstUser.userId}` },
      { key: `user:${firstUser.userId}` },
      { key: `user:${secondUser.userId}` },
    ]);
  });

  it("rejects API-key pseudo-sessions from every provider authorization flow", async () => {
    const user = await signUpTestUser(uniqueTestEmail("rate-provider-session"));
    const apiKey = await createApiKey(user.token, "provider-attempt");
    const attempts = [
      ["/api/connections", { provider_id: "1", institution_id: "1" }],
      ["/api/connections/reconnect", { provider_id: "1", institution_id: "1", account_id: "1" }],
      ["/api/connections/refresh", { provider_id: "1", connection_id: "1" }],
      [
        "/api/connections/teller/complete",
        { access_token: "token", enrollment_id: "enrollment", state: "state" },
      ],
    ] as const;

    for (const [path, body] of attempts) {
      const response = await selfFetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey.key,
        },
        body: JSON.stringify(body),
      });

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "A browser session is required for provider authorization",
      });
    }
    expect(limitSpy).toHaveBeenCalledTimes(attempts.length);
  });

  it("preserves local authenticated behavior when the binding is absent", async () => {
    const user = await signUpTestUser(uniqueTestEmail("rate-no-binding"));
    const mutableEnv = cfEnv as unknown as { RATE_LIMIT?: typeof cfEnv.RATE_LIMIT };
    const binding = mutableEnv.RATE_LIMIT;
    delete mutableEnv.RATE_LIMIT;

    try {
      const response = await authedFetch("/api/account", user.token);
      expect(response.status).toBe(200);
    } finally {
      mutableEnv.RATE_LIMIT = binding;
    }
  });
});
