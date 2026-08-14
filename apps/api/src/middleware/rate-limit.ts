import { env } from "cloudflare:workers";

export const RATE_LIMIT_PERIOD_SECONDS = 60;

export const rateLimitExceededBody = {
  error: "rate_limit_exceeded",
  message: "Too many requests",
} as const;

/** Rate-limit only a verified application principal, never raw credential input. */
export async function isPrincipalRateLimited(userId: string): Promise<boolean> {
  const rateLimit = env.RATE_LIMIT;
  if (rateLimit == null) return false;

  const { success } = await rateLimit.limit({ key: `user:${userId}` });
  return !success;
}
