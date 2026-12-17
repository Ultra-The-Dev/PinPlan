// A small in-memory stand-in for Supabase (Auth JWKS + /user, the OAuth discovery document, and PostgREST reads,
// the my_billing_owner RPC, inserts into sales_documents and markers (ignore-duplicates), PATCH with the stale-write
// guard and the lapsed lock, PATCH on sales_documents and upserts into estimate_lines (office only), and plan images from storage) for the Claude connector tests (tests/mcp*.test.ts).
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

/** A column's value; `client->>name` reads a key of a JSON column, as PostgREST does. */
function valueOf(row: Rec, key: string): unknown {
  const json = key.split("->>");
  if (json.length === 2) {
    const o = row[json[0]];
    return o && typeof o === "object" ? (o as Rec)[json[1]] : undefined;
  }
  return row[key];
}

/** PostgREST-style filtering for the operators the connector uses: eq, neq, in, not.in, ilike, gt, gte, lt, lte, is. */
function matches(row: Rec, key: string, value: string): boolean {
  const v = valueOf(row, key);
  if (value.startsWith("not.")) return !matches(row, key, value.slice(4));
  const op = value.slice(0, value.indexOf("."));
  const arg = value.slice(op.length + 1);
  switch (op) {
    case "eq":
      if (arg === "false" || arg === "true") return (v ?? false) === (arg === "true");
      return String(v) === arg;
    case "neq":
      return String(v) !== arg;
    case "in": {
      const items = [...arg.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).replace(/\\(.)/g, "$1"));
      return items.includes(String(v));
    }
    case "ilike": {
      if (v == null) return false;
      const re = new RegExp(`^${arg.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
      return re.test(String(v));
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (v == null) return false;
      const a = String(v);
      const c = typeof v === "number" ? v - Number(arg) : a < arg ? -1 : a > arg ? 1 : 0;
      return op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : c <= 0;
    }
    case "is":
      return arg === "null" ? v == null : (v ?? false) === (arg === "true");
    default:
      throw new Error(`fake PostgREST: operator ${op} not supported (${key}=${value})`);
  }
}

/** or=(a.ilike.*x*,b.eq.1): any of the conditions. */
function matchesOr(row: Rec, expr: string): boolean {
  const inner = expr.replace(/^\(/, "").replace(/\)$/, "");
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of inner) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts.some((p) => {
    const m = /^(.+?)\.((?:not\.)?(?:eq|neq|in|ilike|gt|gte|lt|lte|is)\..*)$/.exec(p);
    if (!m) throw new Error(`fake PostgREST: can't read or condition ${p}`);
    return matches(row, m[1], m[2]);
  });
}

/** order=a.desc,b.asc */
function ordered(rows: Rec[], order: string | null): Rec[] {
  if (!order) return rows;
  const keys = order.split(",").map((k) => {
    const [col, dir] = k.split(".");
    return { col, desc: dir === "desc" };
  });
  return [...rows].sort((a, b) => {
    for (const { col, desc } of keys) {
      const x = a[col] ?? null;
      const y = b[col] ?? null;
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      if (c) return desc ? -c : c;
    }
    return 0;
  });
}

function filtered(rows: Rec[], params: URLSearchParams): Rec[] {
  let out = rows;
  for (const [k, v] of params) {
    if (k === "or") out = out.filter((r) => matchesOr(r, v));
    else if (!SKIP.has(k)) out = out.filter((r) => matches(r, k, v));
  }
  return out;
}

const SKIP = new Set(["select", "order", "limit", "offset", "or", "on_conflict"]);
/** NOT NULL columns without a default the fake checks on insert (the real tables refuse an explicit null). */
const NOT_NULL: Record<string, string[]> = { tasks: ["number", "title", "status", "created_at", "updated_at", "deleted"], job_logs: ["log_date", "body", "created_at", "updated_at", "deleted"] };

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
    // The caller's own row says their role (state.role); the team's rows are in tables.team_members when a test sets them.
    if (table === "team_members" && url.searchParams.get("user_id") === `eq.${USER}`) return Response.json(state.role ? [{ role: state.role }] : []);
    const officeOnly = ["device_type_prices", "product_prices", "project_finance", "document_settings", "sales_documents", "estimate_lines", "change_orders", "sales_document_payments"];
    // Inserts that ignore duplicates (on_conflict=id + resolution=ignore-duplicates), for the job tables the tools add to.
    if (method === "POST" && (table === "tasks" || table === "job_logs")) {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      const incoming = JSON.parse(String(init.body)) as Rec | Rec[];
      const rows = (state.tables[table] ??= []);
      for (const row of Array.isArray(incoming) ? incoming : [incoming]) {
        if (!(state.tables.projects ?? []).some((pr) => pr.id === row.project_id)) return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
        for (const [k, v] of Object.entries(row)) if (v === null && NOT_NULL[table]?.includes(k)) return Response.json({ code: "23502", message: `null value in column "${k}"` }, { status: 400 });
        if (rows.some((r) => r.id === row.id)) continue;
        rows.push({ ...row, synced_at: new Date().toISOString() });
      }
      return new Response(null, { status: 201 });
    }
    if (method === "POST" && table === "sales_documents") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json({ message: "new row violates row-level security policy" }, { status: 403 });
      const row = JSON.parse(String(init.body)) as Rec;
      const rows = (state.tables.sales_documents ??= []);
      if (rows.some((r) => r.id === row.id)) return new Response(null, { status: 200 });
      rows.push({ ...row, owner_id: OWNER, number: null, synced_at: new Date().toISOString() });
      return new Response(null, { status: 201 });
    }
    // sales_documents: office only (RLS: a technician's PATCH matches no rows); only the clamp_only stale guard, so a
    // write lands whatever its updated_at (the connector checks updated_at in its filter); a number never changes.
    if (method === "PATCH" && table === "sales_documents") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json([]);
      const patch = JSON.parse(String(init.body)) as Rec;
      const out: Rec[] = [];
      for (const row of filtered(state.tables.sales_documents ?? [], url.searchParams)) {
        const number = row.number;
        Object.assign(row, patch);
        if (number != null) row.number = number;
        // issue_document's trigger: leaving draft gives the next number (Q-0001, INV-0001, CN-0001).
        else if (row.status !== "draft") {
          const prefix = row.kind === "invoice" ? "INV" : row.kind === "credit_note" ? "CN" : "Q";
          const n = (state.tables.sales_documents ?? []).filter((r) => r.kind === row.kind && r.number != null).length + 1;
          row.number = `${prefix}-${String(n).padStart(4, "0")}`;
        }
        out.push({ ...row });
      }
      return Response.json(out);
    }
    // Payments (office only; the money trigger works out the invoice: 20261125000400_money_integrity.sql) and client links.
    if (method === "POST" && (table === "sales_document_payments" || table === "document_links")) {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
      const row = JSON.parse(String(init.body)) as Rec;
      const rows = (state.tables[table] ??= []);
      if (rows.some((r) => r.id === row.id)) return new Response(null, { status: 200 });
      rows.push({ ...row, ...(table === "document_links" ? { status: "active" } : {}) });
      if (table === "sales_document_payments") {
        const inv = (state.tables.sales_documents ?? []).find((d) => d.id === row.document_id);
        if (inv) {
          const paid = rows.filter((r) => r.document_id === inv.id && !r.voided && !r.deleted).reduce((a, r) => a + Number(r.amount), 0);
          inv.amount_paid = Math.round(paid * 100) / 100;
          const balance = Math.round((Number(inv.total) - paid) * 100) / 100;
          inv.balance_due = balance;
          inv.status = balance <= 0 ? "paid" : paid > 0 ? "partially_paid" : inv.status;
        }
      }
      return new Response(null, { status: 201 });
    }
    if (method === "PATCH" && table === "document_links") {
      const patch = JSON.parse(String(init.body)) as Rec;
      for (const row of filtered(state.tables.document_links ?? [], url.searchParams)) Object.assign(row, patch);
      return new Response(null, { status: 204 });
    }
    // estimate_lines: office only; upsert on id (merge-duplicates) with the stale-write guard: an older stamp keeps the
    // stored row and stamps it just after.
    if (method === "POST" && table === "estimate_lines") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
      const incoming = JSON.parse(String(init.body)) as Rec | Rec[];
      const rows = (state.tables.estimate_lines ??= []);
      const now = state.now ?? new Date().toISOString();
      const out: Rec[] = [];
      for (const row of Array.isArray(incoming) ? incoming : [incoming]) {
        if (!(state.tables.projects ?? []).some((pr) => pr.id === row.project_id)) return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
        const old = rows.find((r) => r.id === row.id);
        if (!old) {
          rows.push({ ...row });
          out.push({ ...row });
        } else if (Date.parse(String(row.updated_at)) < Date.parse(String(old.updated_at))) {
          old.updated_at = new Date(Math.max(Date.parse(now), Date.parse(String(old.updated_at)) + 1)).toISOString();
          out.push({ ...old });
        } else {
          Object.assign(old, row);
          out.push({ ...old });
        }
      }
      return Response.json(out, { status: 201 });
    }
    // project_finance: office only; upsert on project_id (merge-duplicates), the stale-write guard as above.
    if (method === "POST" && table === "project_finance") {
      if (state.lapsed) return Response.json({ code: "P0001", message: "Northpin subscription inactive" }, { status: 400 });
      if (state.role === "tech") return Response.json({ code: "42501", message: "new row violates row-level security policy" }, { status: 403 });
      const row = JSON.parse(String(init.body)) as Rec;
      const rows = (state.tables.project_finance ??= []);
      const old = rows.find((r) => r.project_id === row.project_id);
      if (!old) {
        const made = { billdu_docs: [], billdu_client_id: null, ...row };
        rows.push(made);
        return Response.json([{ ...made }], { status: 201 });
      }
      if (Date.parse(String(row.updated_at)) >= Date.parse(String(old.updated_at))) Object.assign(old, row);
      return Response.json([{ ...old }], { status: 201 });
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
      const hits = filtered(state.tables[table] ?? [], url.searchParams);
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
    const rows = ordered(filtered(state.tables[table] ?? [], url.searchParams), url.searchParams.get("order"));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    const page = rows.slice(offset, offset + Math.min(limit, 1000));
    // Content-Range as PostgREST sends it (the total only when asked for with Prefer: count=exact).
    const counted = /count=exact/.test(headers.get("prefer") ?? "");
    const range = `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${counted ? rows.length : "*"}`;
    return Response.json(page, { headers: { "content-range": range } });
  };
}

export function newState(tables: Record<string, Rec[]> = {}): FakeState {
  return { tables, role: "owner", owner: OWNER, revoked: new Set(), lapsed: false, oauthEnabled: true, calls: [], files: new Map() };
}
