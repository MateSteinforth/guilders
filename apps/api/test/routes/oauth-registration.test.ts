import { describe, expect, it } from "vitest";

import { selfFetch } from "../helpers";

const registrationBody = {
  client_name: "SEC-009 test client",
  redirect_uris: ["https://mcp-client.example/callback"],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code"],
  response_types: ["code"],
};

describe("OAuth dynamic client scopes", () => {
  it("defaults an omitted scope to identity only", async () => {
    const response = await selfFetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(registrationBody),
    });
    const body = (await response.json()) as { scope?: string };

    expect(response.status).toBe(200);
    expect(body.scope).toBe("openid");
  });

  it("accepts explicit MCP read and write scopes", async () => {
    const response = await selfFetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...registrationBody, scope: "openid read write" }),
    });
    const body = (await response.json()) as { scope?: string };

    expect(response.status).toBe(200);
    expect(body.scope).toBe("openid read write");
  });

  it("rejects an unknown registered scope", async () => {
    const response = await selfFetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...registrationBody, scope: "openid accounts.read" }),
    });
    const body = (await response.json()) as { error?: string };

    expect(response.status).toBe(400);
    expect(body.error).toBe("invalid_scope");
  });
});
