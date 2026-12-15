// A small in-memory stand-in for Supabase (Auth JWKS + /user, the OAuth discovery document, and PostgREST reads,
// the my_billing_owner RPC, inserts into sales_documents and markers (ignore-duplicates), PATCH with the stale-write
// guard and the lapsed lock, and plan images from storage) for the Claude connector tests (tests/mcp*.test.ts).
// It signs real ES256 tokens, so the connector's signature check runs for real.

export const SB_URL = "https://proj.supabase.co";
export const ANON = "anon-key";
export const SITE = "https://northpin.test";
export const USER = "11111111-1111-4111-8111-111111111111";
export const OWNER = USER;
export const KID = "test-key-1";

type Rec = Record<string, unknown>;

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

export interface FakeState {
  tables: Record<string, Rec[]>;
  role: "owner" | "admin" | "tech" | null;
  owner: string | null;
  revoked: Set<string>;
  lapsed: boolean;
  oauthEnabled: boolean;
  calls: { method: string; url: string; auth: string | null; body?: string }[];
  /** Objects in storage buckets: "<bucket>/<path>" → bytes. */
  files: Map<string, Uint8Array>;
  /** Clock for the stale-write guard's now() (ISO). */
  now?: string;
}

export async function makeKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: KID, alg: "ES256", use: "sig" };
  return { pair, jwk };
}

export async function signToken(privateKey: CryptoKey, claims: Rec, header: Rec = { alg: "ES256", kid: KID, typ: "JWT" }): Promise<string> {
  const head = b64urlJson(header);
  const body = b64urlJson(claims);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

export const claimsFor = (patch: Rec = {}): Rec => ({
  iss: `${SB_URL}/auth/v1`,
  sub: USER,
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.com",
  client_id: "claude-client-1",
  session_id: "sess-1",
  iat: Math.floor(Date.now() / 1000) - 10,
  exp: Math.floor(Date.now() / 1000) + 3600,
  ...patch,
});

/** PostgREST-style filtering for the handful of operators the connector uses. */
function matches(row: Rec, key: string, value: string): boolean {
  const v = row[key];
  if (value.startsWith("eq.")) {
    const want = value.slice(3);
    if (want === "false" || want === "true") return (v ?? false) === (want === "true");
    return String(v) === want;
  }
  if (value.startsWith("in.(")) {
    const items = [...value.slice(4, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).replace(/\\(.)/g, "$1"));
    return items.includes(String(v));
  }
  return true;
}

const SKIP = new Set(["select", "order", "limit", "offset", "or", "on_conflict"]);

export function fakeSupabase(state: FakeState, jwk: JsonWebKey) {
  return async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const auth = headers.get("authorization");
    state.calls.push({ method, url: url.href, auth, body: typeof init.body === "string" ? init.body : undefined });
    const token = auth?.replace(/^Bearer /, "") ?? "";
    const p = url.pathname;

    if (p === "/auth/v1/.well-known/jwks.json") return Response.json({ keys: [jwk] });
    if (p === "/.well-known/oauth-authorization-server/auth/v1")
      return state.oauthEnabled
        ? Response.json({ issuer: `${SB_URL}/auth/v1`, authorization_endpoint: `${SB_URL}/auth/v1/oauth/authorize`, scopes_supported: ["openid", "email"] })
        : Response.json({ code: 404, error_code: "feature_disabled", msg: "OAuth server is disabled" }, { status: 404 });
    if (p === "/auth/v1/user") return state.revoked.has(token) ? Response.json({ msg: "session_not_found" }, { status: 403 }) : Response.json({ id: USER });
    const obj = p.match(/^\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/);
    if (obj) {
      if (headers.get("apikey") !== ANON || !auth) return Response.json({ message: "no auth" }, { status: 401 });
      const bytes = state.files.get(`${obj[1]}/${decodeURIComponent(obj[2])}`);
      if (!bytes) return Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 400 });
      return new Response(bytes as BodyInit, { status: 200, headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) } });
    }
    if (!p.startsWith("/rest/v1/")) return new Response("not found", { status: 404 });
    if (headers.get("apikey") !== ANON) return Response.json({ message: "no apikey" }, { status: 401 });

    if (p === "/rest/v1/rpc/my_billing_owner") return Response.json(state.owner);
    const table = p.slice("/rest/v1/".length);
    if (table === "team_members") return Response.json(state.role ? [{ role: state.role }] : []);
    const officeOnly = ["device_type_prices", "product_prices", "project_finance", "document_settings", "sales_documents", "estimate_lines"];
    if (method === "POST" && table === "sales_documents") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json({ message: "new row violates row-level security policy" }, { status: 403 });
      const row = JSON.parse(String(init.body)) as Rec;
      const rows = (state.tables.sales_documents ??= []);
      if (rows.some((r) => r.id === row.id)) return new Response(null, { status: 200 });
      rows.push({ ...row, owner_id: OWNER, number: null, synced_at: new Date().toISOString() });
      return new Response(null, { status: 201 });
    }
    const jobTables = ["markers", "runs", "projects"];
    if (method === "POST" && table === "markers") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      const incoming = JSON.parse(String(init.body)) as Rec | Rec[];
      const rows = (state.tables.markers ??= []);
      for (const row of Array.isArray(incoming) ? incoming : [incoming]) {
        if (!(state.tables.projects ?? []).some((pr) => pr.id === row.project_id)) return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
        if (row.count != null && (Number(row.count) < 2 || Number(row.count) > 9999)) return Response.json({ code: "23514", message: "markers_count_check" }, { status: 400 });
        if (rows.some((r) => r.id === row.id)) continue; // resolution=ignore-duplicates
        rows.push({ ...row, synced_at: new Date().toISOString() });
      }
      return new Response(null, { status: 201 });
    }
    if (method === "PATCH" && jobTables.includes(table)) {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      const patch = JSON.parse(String(init.body)) as Rec;
      const now = state.now ?? new Date().toISOString();
      let hits = state.tables[table] ?? [];
      for (const [k, v] of url.searchParams) if (!SKIP.has(k)) hits = hits.filter((r) => matches(r, k, v));
      const out: Rec[] = [];
      for (const row of hits) {
        // stale_write_guard: an older stamp keeps the stored row and stamps it just after.
        if (typeof patch.updated_at === "string" && Date.parse(patch.updated_at) < Date.parse(String(row.updated_at))) {
          row.updated_at = new Date(Math.max(Date.parse(now), Date.parse(String(row.updated_at)) + 1)).toISOString();
        } else Object.assign(row, patch);
        out.push({ ...row });
      }
      return Response.json(out);
    }
    if (method !== "GET") return Response.json({ message: "unsupported" }, { status: 405 });
    if (state.role === "tech" && officeOnly.includes(table)) return Response.json([]);
    let rows = state.tables[table] ?? [];
    for (const [k, v] of url.searchParams) if (!SKIP.has(k)) rows = rows.filter((r) => matches(r, k, v));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    return Response.json(rows.slice(offset, offset + Math.min(limit, 1000)));
  };
}

export function newState(tables: Record<string, Rec[]> = {}): FakeState {
  return { tables, role: "owner", owner: OWNER, revoked: new Set(), lapsed: false, oauthEnabled: true, calls: [], files: new Map() };
}
