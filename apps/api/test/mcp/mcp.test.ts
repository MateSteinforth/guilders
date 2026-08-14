import { afterEach, describe, expect, it, vi } from "vitest";

const oauthMocks = vi.hoisted(() => ({ verifyAccessToken: vi.fn() }));
vi.mock("../../src/lib/oauth-resource-client", () => ({
  getOauthResourceClient: () => ({ verifyAccessToken: oauthMocks.verifyAccessToken }),
}));

import { parseAuthenticatedScopes } from "../../src/mcp/auth";
import { handleMcp } from "../../src/mcp/handler";
import { TEST_ORIGIN } from "../helpers";

const TEST_ENV = {} as Env;
const TEST_CTX = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
const USER_ID = "mcp-user";
const READ_TOOLS = [
  "get_accounts",
  "get_transactions",
  "get_categories",
  "get_merchants",
  "get_documents",
  "get_document_file",
  "get_balance_history",
  "get_exchange_rates",
  "get_institutions",
].toSorted();
const WRITE_TOOLS = [
  "create_account",
  "create_transaction",
  "create_category",
  "create_merchant",
  "update_account",
  "update_transaction",
  "update_category",
  "update_merchant",
  "delete_account",
  "delete_transaction",
  "delete_category",
  "delete_merchant",
].toSorted();

function mcpRequest(body: object, token = "valid-test-token"): Request {
  return new Request(`${TEST_ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

function authorize(scope?: unknown): void {
  oauthMocks.verifyAccessToken.mockResolvedValue({
    sub: USER_ID,
    ...(scope === undefined ? {} : { scope }),
  });
}

async function initialize(scope?: unknown) {
  authorize(scope);
  const response = await handleMcp(
    mcpRequest({
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
      id: 1,
    }),
    TEST_ENV,
    TEST_CTX,
  );
  return {
    response,
    body: (await response.json()) as {
      result?: { capabilities?: Record<string, unknown> };
      error?: { code: number; message: string };
    },
  };
}

async function listTools(scope: unknown): Promise<string[]> {
  authorize(scope);
  const response = await handleMcp(
    mcpRequest({ jsonrpc: "2.0", method: "tools/list", params: {}, id: 2 }),
    TEST_ENV,
    TEST_CTX,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    result?: { tools?: { name: string }[] };
    error?: { message: string };
  };
  expect(body.error).toBeUndefined();
  return (body.result?.tools ?? []).map((tool) => tool.name).toSorted();
}

describe("MCP endpoint", () => {
  afterEach(() => {
    oauthMocks.verifyAccessToken.mockReset();
  });

  it("rejects a missing authorization header with resource metadata", async () => {
    const request = mcpRequest({ jsonrpc: "2.0", method: "initialize", params: {}, id: 1 });
    request.headers.delete("Authorization");
    const response = await handleMcp(request, TEST_ENV, TEST_CTX);

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("oauth-protected-resource");
    expect(oauthMocks.verifyAccessToken).not.toHaveBeenCalled();
  });

  it.each(["invalid signature", "wrong issuer", "wrong audience", "expired token", "opaque token"])(
    "rejects an access token with %s",
    async () => {
      oauthMocks.verifyAccessToken.mockRejectedValue(new Error("credential sentinel"));
      const response = await handleMcp(
        mcpRequest({ jsonrpc: "2.0", method: "initialize", params: {}, id: 1 }),
        TEST_ENV,
        TEST_CTX,
      );
      const body = (await response.json()) as { error: { message: string } };

      expect(response.status).toBe(401);
      expect(body.error.message).toBe("Unauthorized");
      expect(JSON.stringify(body)).not.toContain("credential sentinel");
    },
  );

  it("rejects a verified token without a subject", async () => {
    oauthMocks.verifyAccessToken.mockResolvedValue({ scope: "read" });
    const response = await handleMcp(
      mcpRequest({ jsonrpc: "2.0", method: "initialize", params: {}, id: 1 }),
      TEST_ENV,
      TEST_CTX,
    );
    expect(response.status).toBe(401);
  });

  it("verifies the token for the MCP audience", async () => {
    const { response } = await initialize("read");

    expect(response.status).toBe(200);
    expect(oauthMocks.verifyAccessToken).toHaveBeenCalledWith("valid-test-token", {
      jwksUrl: `${TEST_ORIGIN}/api/auth/jwks`,
      verifyOptions: { issuer: `${TEST_ORIGIN}/api/auth`, audience: `${TEST_ORIGIN}/mcp` },
    });
  });

  it.each([
    ["missing", undefined],
    ["non-string", ["read"]],
    ["empty", ""],
    ["OIDC-only", "openid profile email"],
    ["unknown", "accounts.read"],
  ])("advertises no financial tools for %s scopes", async (_label, scope) => {
    const { response, body } = await initialize(scope);

    expect(response.status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(body.result?.capabilities).not.toHaveProperty("tools");
  });

  it("grants exactly the read tools for read scope", async () => {
    expect(await listTools("openid read unknown")).toEqual(READ_TOOLS);
  });

  it("grants exactly the mutation tools for write scope", async () => {
    expect(await listTools("openid write unknown")).toEqual(WRITE_TOOLS);
  });

  it("grants all tools only when both financial scopes are present", async () => {
    expect(await listTools("openid read write unknown")).toEqual(
      [...READ_TOOLS, ...WRITE_TOOLS].toSorted(),
    );
  });

  it("does not invoke an ungranted tool", async () => {
    authorize("read");
    const response = await handleMcp(
      mcpRequest({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "create_account", arguments: { name: "forbidden" } },
        id: 3,
      }),
      TEST_ENV,
      TEST_CTX,
    );
    const body = (await response.json()) as {
      result?: { content?: { text?: string }[]; isError?: boolean };
    };

    expect(response.status).toBe(200);
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toMatch(/tool create_account not found/i);
  });
});

describe("authenticated scope parsing", () => {
  it("accepts only whitespace-delimited string claims", () => {
    expect(parseAuthenticatedScopes("openid  read\nwrite")).toEqual(["openid", "read", "write"]);
    expect(parseAuthenticatedScopes("")).toEqual([]);
    expect(parseAuthenticatedScopes(["read"])).toBeNull();
    expect(parseAuthenticatedScopes(undefined)).toBeNull();
  });
});
