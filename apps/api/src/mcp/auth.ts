import { getOauthResourceClient } from "../lib/oauth-resource-client";

const normalizeHeaders = (
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
): Record<string, string> => {
  const normalized: Record<string, string> = {};

  if (!headers) {
    return normalized;
  }

  if (headers instanceof Headers) {
    for (const [key, value] of headers.entries()) {
      normalized[key.toLowerCase()] = value;
    }
    return normalized;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      normalized[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      normalized[key.toLowerCase()] = value.join(", ");
    }
  }

  return normalized;
};

export const parseAuthenticatedScopes = (scope: unknown): string[] | null => {
  if (typeof scope !== "string") return null;
  return scope.split(/\s+/).filter(Boolean);
};

export const verifyMcpRequest = async (
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
): Promise<{ userId: string; scopes: string[] | null }> => {
  const requestHeaders = normalizeHeaders(headers);
  const authHeader =
    requestHeaders.authorization ??
    requestHeaders["x-forwarded-authorization"] ??
    requestHeaders["x-mcp-authorization"];

  const accessToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
  if (!accessToken) {
    throw new Error("missing authorization header");
  }

  let tokenPayload: Record<string, unknown>;
  try {
    tokenPayload = await getOauthResourceClient().verifyAccessToken(accessToken, {
      jwksUrl: `${process.env.BACKEND_URL}/api/auth/jwks`,
      verifyOptions: {
        issuer: `${process.env.BACKEND_URL}/api/auth`,
        audience: `${process.env.BACKEND_URL}/mcp`,
      },
    });
  } catch {
    throw new Error("Unauthorized");
  }

  if (typeof tokenPayload.sub !== "string" || tokenPayload.sub.length === 0) {
    throw new Error("Unauthorized");
  }

  return {
    userId: tokenPayload.sub,
    scopes: parseAuthenticatedScopes(tokenPayload.scope),
  };
};
