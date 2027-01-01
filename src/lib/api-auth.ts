/**
 * Shared API authentication policy.
 *
 * PocketCode is a single-user workspace: there is no account model, so the
 * backend is protected by one bearer API token. Set API_AUTH_TOKEN on the
 * server and send the same value as `Authorization: Bearer <token>` (or
 * `x-api-key: <token>`) from the client.
 *
 * Policy:
 * - `/api/health` stays reachable so server-setup health checks work before a
 *   token is entered; it only reports whether auth is required/configured.
 * - When API_AUTH_TOKEN is set, every other API route requires it.
 * - In production, a missing token fails closed unless the operator explicitly
 *   sets ALLOW_UNAUTHENTICATED_API=1 (private-network / reverse-proxy auth).
 * - In local development an unset token keeps the historical open behaviour.
 */

export function configuredApiToken(): string {
  return (process.env.API_AUTH_TOKEN ?? "").trim();
}

export function unauthenticatedApiAllowed(): boolean {
  return process.env.ALLOW_UNAUTHENTICATED_API === "1";
}

export function isHealthPath(pathname: string): boolean {
  return pathname === "/api/health";
}

export function apiAuthRequired(pathname: string): boolean {
  if (isHealthPath(pathname)) return false;
  if (configuredApiToken()) return true;
  return process.env.NODE_ENV === "production" && !unauthenticatedApiAllowed();
}

export function tokensMatch(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = [...candidate];
  const b = [...expected];
  let mismatch = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = index < a.length ? a[index].codePointAt(0) ?? 0 : 0;
    const right = index < b.length ? b[index].codePointAt(0) ?? 0 : 0;
    mismatch |= left ^ right;
  }
  return mismatch === 0;
}

export function bearerTokenFromHeaders(headers: Headers): string {
  const authorization = headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1]?.trim();
  if (bearer) return bearer;
  return (headers.get("x-api-key") ?? "").trim();
}

export function hasValidApiToken(headers: Headers): boolean {
  const expected = configuredApiToken();
  if (!expected) return false;
  return tokensMatch(bearerTokenFromHeaders(headers), expected);
}

export function apiAuthMisconfigured(): boolean {
  return !configuredApiToken() && process.env.NODE_ENV === "production" && !unauthenticatedApiAllowed();
}
