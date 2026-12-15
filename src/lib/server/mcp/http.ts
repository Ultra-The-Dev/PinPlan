// HTTP side of the Claude connector (server-only): /api/mcp and the OAuth discovery documents. Kept apart from the
// route files so tests can drive it with a fake Supabase (every outside call goes through `fetchImpl`).
//
// Discovery (RFC 9728 / the MCP authorization spec): an unauthenticated call to /api/mcp gets 401 with
// `WWW-Authenticate: Bearer resource_metadata="<site>/.well-known/oauth-protected-resource/api/mcp"`. That document
// names Supabase Auth (`<SUPABASE_URL>/auth/v1`) as the authorization server; Claude reads Supabase's own metadata,
// registers itself, sends the person to Supabase's authorize endpoint, which shows our /oauth/consent page, and then
// calls /api/mcp with the access token it got.
import { clientIpKey, durableRateLimit, rateLimit, type RateLimitRule } from "../rateLimit";
import { readTextLimited } from "../readBody";
import { McpData } from "./data";
import { handleMessage, PROTOCOL_VERSIONS, RPC, rpcError, type RpcResponse } from "./rpc";
import { issuerFor, sessionActive, verifyAccessToken } from "./token";
import { TOOLS, type McpContext } from "./tools";

export const MCP_PATH = "/api/mcp";
export const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;
/** Request bodies past this are refused (413) before they're parsed. */
export const MAX_BODY_BYTES = 256 * 1024;
/** Messages in one batch. */
const MAX_BATCH = 20;

/** Calls without a valid token, per address. */
export const IP_LIMIT: RateLimitRule = { limit: 300, windowMs: 5 * 60_000 };
export const USER_LIMIT: RateLimitRule = { limit: 120, windowMs: 5 * 60_000 };
export const USER_DAILY: RateLimitRule = { limit: 3000, windowMs: 24 * 60 * 60_000 };

/** Scopes Supabase's OAuth server supports that a client may ask for (its discovery document lists them). */
export const SCOPES = ["openid", "email", "profile", "offline_access"];

export interface McpEnv {
  supabaseUrl: string | null;
  anonKey: string | null;
  /** The app's public origin (siteUrl()). */
  site: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Count against the shared limiter (default: durableRateLimit). */
  limit?: (key: string, rule: RateLimitRule) => Promise<{ ok: boolean; retryAfter: number }>;
  log?: (e: unknown) => void;
}

const NO_STORE = { "Cache-Control": "no-store" };

export function protectedResourceMetadata(env: Pick<McpEnv, "supabaseUrl" | "site">): Record<string, unknown> | null {
  if (!env.supabaseUrl) return null;
  return {
    resource: `${env.site}${MCP_PATH}`,
    authorization_servers: [issuerFor(env.supabaseUrl)],
    bearer_methods_supported: ["header"],
    scopes_supported: SCOPES,
    resource_name: "Northpin",
    resource_documentation: `${env.site}/help`,
  };
}

/** GET /.well-known/oauth-protected-resource[/api/mcp]. */
export function resourceMetadataResponse(env: Pick<McpEnv, "supabaseUrl" | "site">): Response {
  const body = protectedResourceMetadata(env);
  if (!body) return Response.json({ error: "Cloud accounts aren't set up on this server." }, { status: 404, headers: NO_STORE });
  return Response.json(body, { headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" } });
}

let asCache: { url: string; at: number; status: number; body: string } | null = null;
const AS_TTL_MS = 5 * 60_000;
const AS_MISS_TTL_MS = 30_000;
export const resetAuthServerCache = () => {
  asCache = null;
};

/**
 * GET /.well-known/oauth-authorization-server on our host: Supabase's own metadata, copied, for clients that look for
 * it on the resource's host. 404 when Supabase's OAuth server is off (or there is no Supabase here).
 */
export async function authServerMetadataResponse(env: Pick<McpEnv, "supabaseUrl" | "fetchImpl" | "now">): Promise<Response> {
  if (!env.supabaseUrl) return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const issuer = new URL(issuerFor(env.supabaseUrl));
  const url = `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`;
  const now = (env.now ?? Date.now)();
  if (!asCache || asCache.url !== url || now - asCache.at > (asCache.status === 200 ? AS_TTL_MS : AS_MISS_TTL_MS)) {
    try {
      const r = await (env.fetchImpl ?? fetch)(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(5_000) });
      const body = await r.text();
      let json = false;
      try {
        json = !!JSON.parse(body) && typeof JSON.parse(body) === "object";
      } catch {
        json = false;
      }
      if (r.ok && json) asCache = { url, at: now, status: 200, body };
      else if (r.status === 404) asCache = { url, at: now, status: 404, body: JSON.stringify({ error: "not_found", error_description: "OAuth server is disabled" }) };
      else return Response.json({ error: "temporarily_unavailable" }, { status: 502, headers: NO_STORE });
    } catch {
      return Response.json({ error: "temporarily_unavailable" }, { status: 502, headers: NO_STORE });
    }
  }
  return new Response(asCache.body, {
    status: asCache.status,
    headers: { "Content-Type": "application/json", "Cache-Control": asCache.status === 200 ? "public, max-age=300" : "no-store", "Access-Control-Allow-Origin": "*" },
  });
}

/** The 401 that starts Claude's sign-in: where to find the resource metadata, and why the token (if any) was refused. */
export function unauthorized(env: Pick<McpEnv, "site">, error?: string): Response {
  const meta = `${env.site}${RESOURCE_METADATA_PATH}`;
  const challenge = error
    ? `Bearer resource_metadata="${meta}", error="invalid_token", error_description="${error.replace(/["\\]/g, "")}"`
    : `Bearer resource_metadata="${meta}"`;
  return Response.json(rpcError(null, -32001, error ?? "Sign in to Northpin to use this connector."), { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": challenge } });
}

const jsonRpc = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });

/**
 * A browser Origin, when sent: https origins are fine (auth is a bearer token, never a cookie, so another site can't
 * act for anyone), as is our own site and localhost in development; plain-http foreign origins and junk are refused
 * (DNS rebinding against a local server). No Origin (server-to-server, as Claude calls): fine.
 */
export function originAllowed(origin: string | null, site: string): boolean {
  if (!origin) return true;
  try {
    const o = new URL(origin);
    if (o.origin === new URL(site).origin || o.protocol === "https:") return true;
    return o.protocol === "http:" && (o.hostname === "localhost" || o.hostname === "127.0.0.1") && new URL(site).hostname === o.hostname;
  } catch {
    return false;
  }
}

/** GET (and anything else that isn't POST): no server-sent event stream here. */
export function methodNotAllowed(): Response {
  return new Response(JSON.stringify(rpcError(null, RPC.invalidRequest, "Method not allowed: send JSON-RPC with POST.")), {
    status: 405,
    headers: { ...NO_STORE, Allow: "POST", "Content-Type": "application/json" },
  });
}

const bearerOf = (req: Request) => {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1] : null;
};

/** POST /api/mcp. */
export async function handleMcpPost(req: Request, env: McpEnv): Promise<Response> {
  if (!env.supabaseUrl || !env.anonKey) return jsonRpc(rpcError(null, RPC.internal, "This server isn't connected to Northpin's cloud, so the connector is off."), 503);
  if (!originAllowed(req.headers.get("origin"), env.site)) return jsonRpc(rpcError(null, RPC.invalidRequest, "Origin not allowed."), 403);

  const limit = env.limit ?? durableRateLimit;
  // Per address, only for calls without a good token (cheap, in memory): every Claude user arrives from the same few
  // Anthropic addresses, so signed-in calls are limited per person below instead.
  const ipLimited = () => {
    const ip = rateLimit(`mcp-ip:${clientIpKey(req)}`, IP_LIMIT, env.now?.());
    return ip.ok ? null : jsonRpc(rpcError(null, -32002, "Too many requests. Wait a little and try again."), 429, { "Retry-After": String(ip.retryAfter) });
  };

  const token = bearerOf(req);
  if (!token) return ipLimited() ?? unauthorized(env);
  const verified = await verifyAccessToken(token, { supabaseUrl: env.supabaseUrl, fetchImpl: env.fetchImpl, now: env.now?.() });
  if (!verified.ok) return ipLimited() ?? unauthorized(env, verified.error);
  const user = verified.user;

  const version = req.headers.get("mcp-protocol-version");
  if (version && !(PROTOCOL_VERSIONS as readonly string[]).includes(version))
    return jsonRpc(rpcError(null, RPC.invalidRequest, `Unsupported MCP-Protocol-Version: ${version.slice(0, 40)}. Supported: ${PROTOCOL_VERSIONS.join(", ")}.`), 400);

  const body = await readTextLimited(req, MAX_BODY_BYTES);
  if (!body.ok) return jsonRpc(rpcError(null, body.status === 413 ? RPC.invalidRequest : RPC.parse, body.status === 413 ? "Request too large." : "Couldn't read the request."), body.status);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.text);
  } catch {
    return jsonRpc(rpcError(null, RPC.parse, "Parse error: the body isn't JSON."), 400);
  }
  const batch = Array.isArray(parsed);
  const messages = batch ? (parsed as unknown[]) : [parsed];
  if (batch && (!messages.length || messages.length > MAX_BATCH)) return jsonRpc(rpcError(null, RPC.invalidRequest, `A batch must hold 1–${MAX_BATCH} messages.`), 400);

  const calls = messages.filter((m) => !!m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call" && (m as { id?: unknown }).id !== undefined).length;
  if (calls) {
    // Per person, counted across every server instance (in memory when the shared store can't be reached).
    for (let i = 0; i < calls; i++) {
      const day = await limit(`mcp-day:${user.id}`, USER_DAILY);
      const r = day.ok ? await limit(`mcp:${user.id}`, USER_LIMIT) : day;
      if (!r.ok) return jsonRpc(rpcError(null, -32002, "You're using the Northpin connector faster than it allows. Wait a few minutes and try again."), 429, { "Retry-After": String(r.retryAfter) });
    }
    // Revoked access (the connection removed, or signed out everywhere) stops now, not when the token expires.
    const active = await sessionActive(token, { supabaseUrl: env.supabaseUrl, anonKey: env.anonKey, fetchImpl: env.fetchImpl });
    if (active === false) return unauthorized(env, "This sign-in was revoked or has ended. Connect Northpin again.");
    if (active === null) return jsonRpc(rpcError(null, RPC.internal, "Couldn't check your sign-in with Northpin right now. Try again in a minute."), 503);
  }

  const ctx: McpContext = { user, site: env.site, data: new McpData({ supabaseUrl: env.supabaseUrl, anonKey: env.anonKey, token, fetchImpl: env.fetchImpl }) };
  const out: RpcResponse[] = [];
  for (const m of messages) {
    const r = await handleMessage(m, TOOLS, ctx, env.log ?? ((e) => console.error("[mcp]", e)));
    if (r) out.push(r);
  }
  if (!out.length) return new Response(null, { status: 202, headers: NO_STORE });
  return jsonRpc(batch ? out : out[0]);
}
