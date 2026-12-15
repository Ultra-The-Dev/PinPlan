// Access tokens for the Claude connector (server-only). Claude signs the person in through Supabase Auth's own OAuth
// 2.1 server (docs/mcp-connector.md); what it then sends is a Supabase user JWT for that person, signed with the
// project's asymmetric key (ES256), with a `client_id` claim naming the OAuth client. This checks it here, without a
// round trip: the signature against the project's published keys (JWKS, cached), the issuer, expiry, the role, and
// that it is an OAuth token. An ordinary app sign-in token (no client_id) is refused: the connector only accepts what
// the person approved on the consent page. `sessionActive` then asks Supabase whether the grant still stands
// (revoked access stops at once, not when the token expires).

export interface McpUser {
  id: string;
  email: string | null;
  /** The OAuth client the person approved (Claude). */
  clientId: string;
  /** Session id from the token, when present. */
  sessionId: string | null;
  token: string;
}

export type VerifyResult = { ok: true; user: McpUser } | { ok: false; error: string };

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  crv?: string;
  [k: string]: unknown;
}

const JWKS_TTL_MS = 10 * 60_000;
/** A key id we don't know is looked up again at most this often (a forged kid can't make us hammer the endpoint). */
const JWKS_MISS_MS = 60_000;
/** Clock skew allowed on exp / nbf / iat. */
const SKEW_S = 30;

let jwksCache: { url: string; keys: Jwk[]; at: number } | null = null;

/** Test helper: forget the cached keys. */
export function resetJwksCache() {
  jwksCache = null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlBytes(s))) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The issuer Supabase Auth puts in its tokens: `<project URL>/auth/v1`. */
export const issuerFor = (supabaseUrl: string) => `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;

async function jwks(supabaseUrl: string, fetchImpl: typeof fetch, now: number, refresh: boolean): Promise<Jwk[]> {
  const url = `${issuerFor(supabaseUrl)}/.well-known/jwks.json`;
  const fresh = jwksCache && jwksCache.url === url && now - jwksCache.at < (refresh ? JWKS_MISS_MS : JWKS_TTL_MS);
  if (fresh) return jwksCache!.keys;
  const r = await fetchImpl(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(5_000) });
  if (!r.ok) throw new Error(`jwks ${r.status}`);
  const body = (await r.json()) as { keys?: unknown };
  const keys = Array.isArray(body.keys) ? (body.keys as Jwk[]).filter((k) => k && typeof k === "object") : [];
  jwksCache = { url, keys, at: now };
  return keys;
}

const ALGS: Record<string, { importAlg: EcKeyImportParams | RsaHashedImportParams; verifyAlg: EcdsaParams | AlgorithmIdentifier }> = {
  ES256: { importAlg: { name: "ECDSA", namedCurve: "P-256" }, verifyAlg: { name: "ECDSA", hash: "SHA-256" } },
  RS256: { importAlg: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verifyAlg: { name: "RSASSA-PKCS1-v1_5" } },
};

/**
 * Verify a bearer token. Checks: three parts; an asymmetric algorithm we know (ES256, RS256) with a key from the
 * project's JWKS; the signature; iss = `<SUPABASE_URL>/auth/v1`; exp in the future, nbf/iat not in the future;
 * role "authenticated"; sub a user id; and a client_id claim (an OAuth token, not an app session).
 */
export async function verifyAccessToken(token: string, opts: { supabaseUrl: string; fetchImpl?: typeof fetch; now?: number }): Promise<VerifyResult> {
  const fail = (error: string): VerifyResult => ({ ok: false, error });
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !p || !/^[A-Za-z0-9_-]+$/.test(p))) return fail("The access token is malformed.");
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (!header || !claims) return fail("The access token is malformed.");
  const alg = typeof header.alg === "string" ? header.alg : "";
  const spec = ALGS[alg];
  if (!spec || typeof header.kid !== "string" || !header.kid) return fail("The access token isn't signed with a key this server accepts.");

  const fetchImpl = opts.fetchImpl ?? fetch;
  const nowMs = opts.now ?? Date.now();
  let key: Jwk | undefined;
  try {
    key = (await jwks(opts.supabaseUrl, fetchImpl, nowMs, false)).find((k) => k.kid === header.kid);
    if (!key) key = (await jwks(opts.supabaseUrl, fetchImpl, nowMs, true)).find((k) => k.kid === header.kid);
  } catch {
    return fail("Couldn't check the access token right now.");
  }
  if (!key || (key.alg && key.alg !== alg)) return fail("The access token's signing key isn't known.");

  try {
    const pub = await crypto.subtle.importKey("jwk", key as JsonWebKey, spec.importAlg, false, ["verify"]);
    const ok = await crypto.subtle.verify(spec.verifyAlg, pub, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return fail("The access token's signature is invalid.");
  } catch {
    return fail("The access token's signature is invalid.");
  }

  const now = Math.floor(nowMs / 1000);
  if (claims.iss !== issuerFor(opts.supabaseUrl)) return fail("The access token was issued by someone else.");
  if (typeof claims.exp !== "number" || claims.exp <= now - SKEW_S) return fail("The access token has expired.");
  if (typeof claims.nbf === "number" && claims.nbf > now + SKEW_S) return fail("The access token isn't valid yet.");
  if (typeof claims.iat === "number" && claims.iat > now + SKEW_S) return fail("The access token isn't valid yet.");
  if (claims.role !== "authenticated") return fail("The access token isn't for a signed-in person.");
  if (typeof claims.sub !== "string" || !UUID.test(claims.sub)) return fail("The access token isn't for a signed-in person.");
  if (typeof claims.client_id !== "string" || !claims.client_id) return fail("Connect through Claude's connector settings; app sign-in tokens aren't accepted here.");
  return {
    ok: true,
    user: {
      id: claims.sub,
      email: typeof claims.email === "string" ? claims.email : null,
      clientId: claims.client_id,
      sessionId: typeof claims.session_id === "string" ? claims.session_id : null,
      token,
    },
  };
}

/**
 * Does Supabase still accept this token (the person hasn't signed out everywhere or revoked the connection)? The
 * signature check alone would keep a revoked token working until it expires. True / false; null when Auth didn't answer.
 */
export async function sessionActive(token: string, opts: { supabaseUrl: string; anonKey: string; fetchImpl?: typeof fetch }): Promise<boolean | null> {
  try {
    const r = await (opts.fetchImpl ?? fetch)(`${issuerFor(opts.supabaseUrl)}/user`, {
      headers: { apikey: opts.anonKey, Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (r.ok) return true;
    if (r.status === 401 || r.status === 403 || r.status === 404) return false;
    return null;
  } catch {
    return null;
  }
}
