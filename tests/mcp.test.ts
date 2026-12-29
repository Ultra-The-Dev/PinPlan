// The Claude connector (docs/mcp-connector.md): JSON-RPC handling, the OAuth challenge, token checks, the tools
// against an in-memory Supabase (tests/helpers/fakeSupabase.ts), estimate parity with the app, and idempotent drafts.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { projectEstimate } from "@/lib/estimate";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { inList, searchTerm } from "@/lib/server/mcp/data";
import { authServerMetadataResponse, handleMcpPost, MAX_BODY_BYTES, methodNotAllowed, originAllowed, protectedResourceMetadata, resetAuthServerCache, type McpEnv } from "@/lib/server/mcp/http";
import { handleMessage, LATEST_PROTOCOL_VERSION, negotiateVersion, validate } from "@/lib/server/mcp/rpc";
import { resetJwksCache, verifyAccessToken } from "@/lib/server/mcp/token";
import { editStampAfter, floorKey, MAX_IMAGE_BYTES, pinId, planImagePath, resolveType, stagingSpots } from "@/lib/server/mcp/pins";
import { appendExtraLines, draftQuoteId, TOOLS, type McpContext } from "@/lib/server/mcp/tools";
import { editStamp } from "@/lib/db";
import { OUTDOOR_SEED_IDS } from "@/lib/catalog";
import { builtInAdditions } from "@/lib/trades";
import { TABLES, toRemote } from "@/lib/syncMap";
import type { DeviceType, DocLine, PricingSettings, Product, Project } from "@/lib/types";
import { ANON, claimsFor, fakeSupabase, makeKeys, newState, OWNER, SB_URL, signToken, SITE, USER, type FakeState } from "./helpers/fakeSupabase";

const ts = "2026-12-01T10:00:00.000Z";
const OTHER_OWNER = "22222222-2222-4222-8222-222222222222";

const project: Project = { id: "p1", clientName: "Acme Homes", address: "1 Main St", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts };
const sheets = [
  { id: "s1", projectId: "p1", name: "Level 1", pageNumber: 1, order: 0, imageId: "i1", width: 100, height: 100, createdAt: ts, updatedAt: ts },
  { id: "s2", projectId: "p1", name: "Old", pageNumber: 2, order: 1, imageId: "i2", width: 100, height: 100, createdAt: ts, updatedAt: ts, deleted: true },
];
const marker = (id: string, sheetId: string, deviceTypeId: string, extra: Record<string, unknown> = {}) => ({
  id, projectId: "p1", sheetId, deviceTypeId, x: 0.5, y: 0.5, label: id, room: "Kitchen", mount: "ceiling", wireType: "Cat6", notes: "", createdAt: ts, updatedAt: ts, ...extra,
});
const markers = [
  marker("m1", "s1", "cam-indoor"),
  marker("m2", "s1", "cam-indoor", { count: 4 }),
  marker("m3", "s1", "wap", { tentative: true }),
  marker("m4", "s2", "cam-indoor"), // on a deleted floor
  marker("m5", "s1", "cam-indoor", { deleted: true }),
];
const runs = [{ id: "r1", projectId: "p1", sheetId: "s1", kind: "wire", points: [], typedFt: 50, wireType: "Cat6", createdAt: ts, updatedAt: ts }];
const estimateLines = [{ id: "p1:custom:abc", projectId: "p1", key: "custom:abc", description: "Permit", qty: 1, unitPrice: 150, sort: 1, updatedAt: ts }];
const wapSeed = seedCatalog().find((d) => d.id === "wap")!;
const pricingSection = { markupPct: 10, taxPct: 8, laborMode: "separate", wirePrices: { Cat6: 0.5 }, includeTentative: false, currency: "USD" };

function remoteTables(): FakeState["tables"] {
  return {
    projects: [{ ...toRemote("projects", project as never), owner_id: OWNER, pricing: null }, { ...toRemote("projects", { ...project, id: "p2", clientName: "Beta", status: "approved" } as never), owner_id: OWNER }],
    sheets: sheets.map((s) => toRemote("sheets", s)),
    markers: markers.map((m) => toRemote("markers", m)),
    runs: runs.map((r) => toRemote("runs", r)),
    closets: [],
    estimate_lines: estimateLines.map((l) => toRemote("estimateLines", l)),
    device_types: [
      { ...toRemote("deviceTypes", { ...wapSeed, name: "Ceiling AP", updatedAt: ts } as never), unit_price: 0, labor_price: 0, owner_id: OWNER },
      { ...toRemote("deviceTypes", { ...seedCatalog()[0], name: "Someone else's", updatedAt: ts } as never), owner_id: OTHER_OWNER },
    ],
    device_type_prices: [
      { owner_id: OWNER, device_type_id: "cam-indoor", unit_price: 100, labor_price: 20, billdu_product_id: null, updated_at: ts },
      { owner_id: OWNER, device_type_id: "wap", unit_price: 80, labor_price: 10, billdu_product_id: null, updated_at: ts },
    ],
    products: [],
    product_prices: [],
    project_finance: [{ project_id: "p1", pricing: { markupPct: 20 }, billdu_docs: [], billdu_client_id: null, updated_at: ts }],
    document_settings: [{ config: { depositPct: 25 }, preferences: { pricing: { value: pricingSection, updatedAt: ts } } }],
    company_settings: [{ business_name: "Acme Low Voltage", preferences: {} }],
    sales_documents: [],
  };
}

let keys: Awaited<ReturnType<typeof makeKeys>>;
let state: FakeState;
let token: string;
let env: McpEnv;

beforeAll(async () => {
  keys = await makeKeys();
});

beforeEach(async () => {
  resetRateLimits();
  resetJwksCache();
  resetAuthServerCache();
  state = newState(remoteTables());
  token = await signToken(keys.pair.privateKey, claimsFor());
  env = { supabaseUrl: SB_URL, anonKey: ANON, site: SITE, fetchImpl: fakeSupabase(state, keys.jwk), limit: async () => ({ ok: true, retryAfter: 0 }), log: () => undefined };
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

async function rpc(method: string, params: Record<string, unknown> = {}, id: number | string = 1) {
  const r = await handleMcpPost(post({ jsonrpc: "2.0", id, method, params }), env);
  return { status: r.status, body: (await r.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } } };
}
async function call(name: string, args: Record<string, unknown>) {
  const { body } = await rpc("tools/call", { name, arguments: args });
  const result = body.result as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
  return { ...result, text: result.content[0].text, data: result.structuredContent as Record<string, unknown> & { [k: string]: never } };
}

describe("JSON-RPC handling", () => {
  it("initialize negotiates the protocol version", async () => {
    for (const v of ["2025-06-18", "2025-11-25", "2025-03-26"]) {
      const { body } = await rpc("initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "test", version: "1" } });
      expect(body.result?.protocolVersion).toBe(v);
      expect(body.result?.capabilities).toEqual({ tools: { listChanged: false } });
      expect((body.result?.serverInfo as { name: string }).name).toBe("northpin");
      const instructions = String(body.result?.instructions);
      expect(instructions).toMatch(/Show the person the preview and get their OK before applying; the owner asked to confirm every change\./);
      expect(instructions).toMatch(/What can be deleted: pins, draft quotes and lines on a draft quote/);
      expect(instructions).not.toMatch(/Nothing is ever deleted/);
    }
    expect(negotiateVersion("1999-01-01")).toBe(LATEST_PROTOCOL_VERSION);
    expect(negotiateVersion(undefined)).toBe(LATEST_PROTOCOL_VERSION);
  });

  it("answers ping, lists tools and refuses unknown methods and tools", async () => {
    expect((await rpc("ping")).body.result).toEqual({});
    const list = (await rpc("tools/list")).body.result!.tools as { name: string; description: string; inputSchema: { additionalProperties: boolean }; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    expect(list.map((t) => t.name)).toEqual([
      "list_jobs", "get_job", "get_job_estimate", "list_quotes", "get_quote", "create_draft_quote",
      "list_floors", "list_device_types", "get_floor_plan", "add_pins", "update_pins", "delete_pins", "set_job_product",
      "search", "list_pins", "get_wiring", "get_install_progress", "set_job_status",
      "list_tasks", "get_task", "add_task", "list_photos", "get_photo", "list_checklists", "get_checklist", "list_daily_logs", "get_daily_log", "add_job_note",
      "list_forms", "get_form", "list_rfis", "get_rfi", "get_schedule", "list_files",
      "list_invoices", "get_invoice", "list_documents", "get_job_billing", "list_change_orders", "get_change_order", "list_price_list", "get_company",
      "update_draft_quote", "delete_draft_quote", "set_estimate_prices",
    ]);
    for (const t of list) expect(t.inputSchema.additionalProperties).toBe(false);
    expect(list.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual([
      "create_draft_quote", "add_pins", "update_pins", "delete_pins", "set_job_product", "set_job_status", "add_task", "add_job_note", "update_draft_quote", "delete_draft_quote", "set_estimate_prices",
    ]);
    // Only the tools that change or delete existing things say so.
    expect(list.filter((t) => t.annotations.destructiveHint).map((t) => t.name)).toEqual(["update_pins", "delete_pins", "set_job_product", "set_job_status", "update_draft_quote", "delete_draft_quote", "set_estimate_prices"]);
    // The deleting and editing tools take preview and say to confirm first.
    for (const n of ["delete_pins", "update_draft_quote", "delete_draft_quote", "set_estimate_prices"]) {
      const t = list.find((x) => x.name === n)! as unknown as { description: string; inputSchema: { properties: Record<string, unknown> } };
      expect(t.inputSchema.properties.preview, n).toBeTruthy();
      expect(t.description, n).toMatch(/get their OK before applying; the owner asked to confirm every change/);
    }
    // Descriptions say what each tool returns; every list that can be long pages.
    for (const t of list) expect(t.description.length, t.name).toBeGreaterThan(60);
    // Deleting has its own tools: no tool takes a "deleted" field anywhere in its input.
    expect(JSON.stringify(list.map((t) => t.inputSchema))).not.toMatch(/"deleted"/);
    expect((await rpc("resources/list")).body.error?.code).toBe(-32601);
    expect((await rpc("tools/call", { name: "delete_everything" })).body.error?.code).toBe(-32602);
  });

  it("accepts notifications with 202 and no body, and handles batches", async () => {
    const r = await handleMcpPost(post({ jsonrpc: "2.0", method: "notifications/initialized" }), env);
    expect(r.status).toBe(202);
    expect(await r.text()).toBe("");
    const b = await handleMcpPost(post([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "nope" }]), env);
    const out = (await b.json()) as { id: number; error?: unknown }[];
    expect(out.map((o) => o.id)).toEqual([1, 2]);
    expect(out[1].error).toBeTruthy();
  });

  it("rejects bad JSON, bad requests, other HTTP methods, big bodies, foreign origins and unknown protocol headers", async () => {
    expect((await handleMcpPost(post("{not json"), env)).status).toBe(400);
    expect((await (await handleMcpPost(post({ id: 1, method: "ping" }), env)).json()).error.code).toBe(-32600);
    const g = methodNotAllowed();
    expect(g.status).toBe(405);
    expect(g.headers.get("allow")).toBe("POST");
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(MAX_BODY_BYTES) } });
    expect((await handleMcpPost(post(big), env)).status).toBe(413);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://evil.example" }), env)).status).toBe(403);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://claude.ai" }), env)).status).toBe(200);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: SITE }), env)).status).toBe(200);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2030-01-01" }), env)).status).toBe(400);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2025-06-18" }), env)).status).toBe(200);
    expect(originAllowed(null, SITE)).toBe(true);
    expect(originAllowed("http://northpin.test", SITE)).toBe(false);
  });

  it("returns invalid arguments as a tool error the model can read", async () => {
    const r = await call("list_jobs", { limit: 500, extra: 1 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/limit must be at most 50/);
    expect(r.text).toMatch(/extra is not a known field/);
    expect(validate(TOOLS[5].inputSchema, { job_id: "p1", request_id: "r", lines: [{ description: "x", qty: 1 }] })[0]).toMatch(/unit_price is required/);
  });

  it("handleMessage ignores client responses and reports thrown errors without details", async () => {
    expect(await handleMessage({ jsonrpc: "2.0", id: 5, result: {} }, TOOLS, {} as McpContext)).toBeNull();
    const boom = { ...TOOLS[0], run: async () => { throw new Error("secret stack detail"); } };
    const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_jobs", arguments: {} } }, [boom], {} as McpContext);
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});

describe("auth", () => {
  const challenge = `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/api/mcp"`;

  it("asks for sign-in with the resource metadata when there is no token", async () => {
    const r = await handleMcpPost(new Request(`${SITE}/api/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) }), env);
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBe(challenge);
  });

  it("refuses bad tokens with error=invalid_token", async () => {
    const bad = async (t: string) => {
      token = t;
      const r = await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }), env);
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toContain(challenge);
      expect(r.headers.get("www-authenticate")).toContain('error="invalid_token"');
      return r;
    };
    const good = token;
    await bad("not-a-jwt");
    await bad(`${good.slice(0, -4)}AAAA`); // signature changed
    await bad(await signToken(keys.pair.privateKey, claimsFor({ client_id: undefined }))); // an app session, not OAuth
    await bad(await signToken(keys.pair.privateKey, claimsFor({ iss: "https://other.supabase.co/auth/v1" })));
    await bad(await signToken(keys.pair.privateKey, claimsFor({ exp: Math.floor(Date.now() / 1000) - 120 })));
    await bad(await signToken(keys.pair.privateKey, claimsFor({ role: "anon" })));
    await bad(await signToken(keys.pair.privateKey, claimsFor(), { alg: "HS256", kid: "test-key-1" }));
    await bad(await signToken(keys.pair.privateKey, claimsFor(), { alg: "ES256", kid: "unknown" }));
  });

  it("verifies a good token offline, caching the keys", async () => {
    const f = fakeSupabase(state, keys.jwk);
    const v1 = await verifyAccessToken(token, { supabaseUrl: SB_URL, fetchImpl: f });
    const v2 = await verifyAccessToken(token, { supabaseUrl: SB_URL, fetchImpl: f });
    expect(v1.ok && v2.ok).toBe(true);
    if (v1.ok) expect(v1.user).toMatchObject({ id: USER, clientId: "claude-client-1", email: "owner@example.com" });
    expect(state.calls.filter((c) => c.url.endsWith("/jwks.json"))).toHaveLength(1);
  });

  it("stops a revoked connection at once on tool calls", async () => {
    state.revoked.add(token);
    const r = await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_jobs", arguments: {} } }), env);
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("limits calls without a valid token per address, but not signed-in calls", async () => {
    const anon = () => handleMcpPost(new Request(`${SITE}/api/mcp`, { method: "POST", body: "{}" }), env);
    for (let i = 0; i < 300; i++) expect((await anon()).status).toBe(401);
    expect((await anon()).status).toBe(429);
    expect((await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "ping" }), env)).status).toBe(200);
  });

  it("rate limits per person", async () => {
    env.limit = async () => ({ ok: false, retryAfter: 30 });
    const r = await handleMcpPost(post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_jobs", arguments: {} } }), env);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
  });

  it("reads data only with the person's token and the anon key", async () => {
    await call("get_job_estimate", { job_id: "p1" });
    const rest = state.calls.filter((c) => c.url.includes("/rest/v1/"));
    expect(rest.length).toBeGreaterThan(5);
    for (const c of rest) expect(c.auth).toBe(`Bearer ${token}`);
  });
});

describe("discovery documents", () => {
  it("protected resource metadata points at Supabase Auth", () => {
    expect(protectedResourceMetadata({ supabaseUrl: SB_URL, site: SITE })).toMatchObject({
      resource: `${SITE}/api/mcp`,
      authorization_servers: [`${SB_URL}/auth/v1`],
      bearer_methods_supported: ["header"],
      resource_name: "Northpin",
    });
    expect(protectedResourceMetadata({ supabaseUrl: null, site: SITE })).toBeNull();
  });

  it("copies Supabase's authorization server metadata, and its 404 while the OAuth server is off", async () => {
    const f = fakeSupabase(state, keys.jwk);
    const on = await authServerMetadataResponse({ supabaseUrl: SB_URL, fetchImpl: f });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { issuer: string }).issuer).toBe(`${SB_URL}/auth/v1`);
    resetAuthServerCache();
    state.oauthEnabled = false;
    expect((await authServerMetadataResponse({ supabaseUrl: SB_URL, fetchImpl: f })).status).toBe(404);
    expect((await authServerMetadataResponse({ supabaseUrl: null })).status).toBe(404);
  });
});

describe("tools", () => {
  it("list_jobs: jobs with device counts from placed devices only", async () => {
    const r = await call("list_jobs", {});
    const jobs = r.data.jobs as unknown as { id: string; device_count: number; link: string }[];
    expect(jobs.map((j) => j.id).sort()).toEqual(["p1", "p2"]);
    // 1 + a count pin of 4 + 1 tentative; not the one on the deleted floor or the deleted pin.
    expect(jobs.find((j) => j.id === "p1")!.device_count).toBe(6);
    expect(jobs.find((j) => j.id === "p1")!.link).toBe(`${SITE}/project?id=p1`);
    const approved = await call("list_jobs", { status: "approved" });
    expect((approved.data.jobs as unknown as { id: string }[]).map((j) => j.id)).toEqual(["p2"]);
  });

  it("get_job: takeoff per floor", async () => {
    const r = await call("get_job", { job_id: "p1" });
    const floors = r.data.floors as unknown as { name: string; devices: { type_id: string; name: string; count: number; tentative: number }[]; wire_feet: Record<string, number> }[];
    expect(floors.map((f) => f.name)).toEqual(["Level 1"]);
    expect(floors[0].devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type_id: "cam-indoor", name: "Indoor camera", count: 5, tentative: 0 }),
        expect.objectContaining({ type_id: "wap", name: "Ceiling AP", count: 1, tentative: 1 }),
      ]),
    );
    expect(floors[0].wire_feet).toEqual({ Cat6: 50 });
    expect((await call("get_job", { job_id: "nope" })).isError).toBe(true);
  });

  it("get_job_estimate: the same estimate the app builds (prices from the office tables, company and job pricing)", async () => {
    const r = await call("get_job_estimate", { job_id: "p1" });
    expect(r.isError).toBeFalsy();
    // What a device that synced has: the built-in catalog, the company's rows over it, prices from the price tables.
    const catalog: DeviceType[] = seedCatalog().map((d) =>
      d.id === "cam-indoor" ? { ...d, unitPrice: 100, laborPrice: 20 } : d.id === "wap" ? { ...d, name: "Ceiling AP", unitPrice: 80, laborPrice: 10 } : d,
    );
    const pricing: PricingSettings = { ...DEFAULT_SETTINGS.pricing, ...pricingSection, laborMode: "separate", wirePrices: { ...DEFAULT_SETTINGS.pricing.wirePrices, Cat6: 0.5 }, markupPct: 20 };
    const want = projectEstimate({ project: { ...project, pricing: { markupPct: 20 } }, sheets: sheets as never, markers: markers as never, runs: runs as never, closets: [], estimateLines: estimateLines as never }, catalog, [], pricing);
    expect(r.data.total).toBe(want.total);
    expect(r.data.subtotal).toBe(want.subtotal);
    expect(r.data.tax).toBe(want.tax);
    expect((r.data.lines as unknown as { key: string; total: number }[]).map((l) => [l.key, l.total])).toEqual(want.lines.map((l) => [l.key, l.total]));
    expect(r.data.markup_pct).toBe(20);
    expect(want.total).toBeGreaterThan(0);
  });

  it("technicians get a plain refusal for prices and quotes, but can read jobs", async () => {
    state.role = "tech";
    for (const [name, args] of [["get_job_estimate", { job_id: "p1" }], ["list_quotes", {}], ["get_quote", { quote_id: "q" }], ["create_draft_quote", { job_id: "p1", request_id: "r1" }]] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.text).toMatch(/technician/);
    }
    expect((await call("get_job", { job_id: "p1" })).isError).toBeFalsy();
    expect(state.calls.some((c) => c.url.includes("device_type_prices"))).toBe(false);
  });

  it("create_draft_quote: a draft built like New quote from job pricing, idempotent per request_id", async () => {
    const first = await call("create_draft_quote", { job_id: "p1", request_id: "req-1", title: "Phase 1", notes: "Includes permit.", lines: [{ description: "Rack labor", qty: 2, unit_price: 75.5, unit: "hr" }] });
    expect(first.isError).toBeFalsy();
    expect(first.data.created).toBe(true);
    const q = first.data.quote as unknown as { id: string; status: string; number?: string; total: number; link: string; lines: { section?: string; description?: string }[]; sections: { title: string }[] };
    expect(q.status).toBe("draft");
    expect(q.number).toBeUndefined(); // drafts have no number (nulls are left out of answers)
    expect(q.id).toBe(await draftQuoteId(USER, "p1", "req-1"));
    expect(q.link).toBe(`${SITE}/project?id=p1&tab=money&step=quote&doc=${encodeURIComponent(q.id)}`);
    const sections = q.lines.filter((l) => l.section).map((l) => l.section);
    expect(sections.at(-1)).toBe("Additional items");
    expect(q.lines.at(-1)).toMatchObject({ description: "Rack labor" });

    const stored = state.tables.sales_documents;
    expect(stored).toHaveLength(1);
    // Every column the apps' sync reads is there, so devices pull it like any other document.
    for (const col of Object.values(TABLES.salesDocs.columns)) expect(stored[0], col).toHaveProperty(col);
    expect(stored[0]).toMatchObject({ kind: "quote", status: "draft", project_id: "p1", source: "estimate", title: "Phase 1", deleted: false });
    expect(String(stored[0].notes)).toMatch(/^Includes permit\.\n\n/);
    expect(stored[0].deposit).toEqual({ type: "pct", value: 25 });

    const again = await call("create_draft_quote", { job_id: "p1", request_id: "req-1" });
    expect(again.data.created).toBe(false);
    expect((again.data.quote as unknown as { id: string }).id).toBe(q.id);
    expect(state.tables.sales_documents).toHaveLength(1);

    const other = await call("create_draft_quote", { job_id: "p1", request_id: "req-2" });
    expect((other.data.quote as unknown as { id: string }).id).not.toBe(q.id);
    expect(state.tables.sales_documents).toHaveLength(2);

    // Read back through the quote tools.
    const listed = await call("list_quotes", { job_id: "p1" });
    expect((listed.data.quotes as unknown[]).length).toBe(2);
    const got = await call("get_quote", { quote_id: q.id });
    expect((got.data.quote as unknown as { total: number }).total).toBe(q.total);
  });

  it("create_draft_quote: a deleted draft or a request_id used for another job isn't reused", async () => {
    await call("create_draft_quote", { job_id: "p1", request_id: "req-x" });
    state.tables.sales_documents[0].deleted = true;
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "req-x" })).text).toMatch(/deleted/);
    expect(await draftQuoteId(USER, "p1", "a")).not.toBe(await draftQuoteId(USER, "p2", "a"));
    expect(await draftQuoteId(USER, "p1", "a")).not.toBe(await draftQuoteId(OTHER_OWNER, "p1", "a"));
  });

  it("create_draft_quote: a lapsed company is read-only", async () => {
    state.lapsed = true;
    const r = await call("create_draft_quote", { job_id: "p1", request_id: "req-l" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/read-only/);
  });

  it("create_draft_quote: extra lines are checked and capped", async () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ description: `x${i}`, qty: 1, unit_price: 1 }));
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "r", lines: many })).text).toMatch(/more than 50/);
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "r", lines: [{ description: "x", qty: -1, unit_price: 1 }] })).text).toMatch(/at least 0/);
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "r", lines: [{ description: "x", qty: 1, unit_price: 1e12 }] })).text).toMatch(/at most/);
    expect(state.tables.sales_documents).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- plan tools (pins)

type Pin = { id: string; type_id: string; code: string; label: string; x: number; y: number; room: string | null; count: number; tentative: boolean; product: { id: string; name: string; chosen_on: string } | null; staged?: boolean };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const product = (id: string, brand: string, model: string, extra: Partial<Product> = {}): Product => ({ id, deviceTypeId: "wap", brand, model, unitPrice: 0, laborPrice: 0, updatedAt: ts, ...extra });

function addPlanFixtures() {
  const t = state.tables;
  t.sheets.push(
    toRemote("sheets", { id: "s3", projectId: "p1", name: "2nd floor", pageNumber: 3, order: 2, imageId: "i3", width: 2000, height: 1000, pxPerFt: 10, createdAt: ts, updatedAt: ts }),
    toRemote("sheets", { id: "s4", projectId: "p1", name: "Outdoor", pageNumber: 4, order: 3, imageId: "i4", width: 1000, height: 1000, createdAt: ts, updatedAt: ts }),
  );
  t.sheets[0].image_path = "p1/i1";
  t.markers.push(toRemote("markers", marker("m6", "s1", "cam-indoor", { label: "CAM-1-04", x: 0.3, y: 0.3 })));
  t.markers.push(toRemote("markers", marker("other", "s1", "cam-indoor", { projectId: "p2" })));
  t.closets.push(toRemote("closets", { id: "c1", projectId: "p1", sheetId: "s1", kind: "equipment", x: 0.9, y: 0.9, name: "Equipment closet", createdAt: ts, updatedAt: ts }));
  const prods = [product("prod-u7", "Ubiquiti", "U7 Pro", { sku: "U7-PRO" }), product("prod-e7", "eero", "7"), product("prod-e6", "eero", "6")];
  t.products = prods.map((p) => ({ ...toRemote("products", p as never), unit_price: 0, labor_price: 0, owner_id: OWNER }));
  t.product_prices = [
    { owner_id: OWNER, product_id: "prod-u7", unit_price: 189, labor_price: 60, updated_at: ts },
    { owner_id: OWNER, product_id: "prod-e7", unit_price: 169, labor_price: 50, updated_at: ts },
    { owner_id: OWNER, product_id: "prod-e6", unit_price: 99, labor_price: 40, updated_at: ts },
  ];
  state.files.set("plans/p1/i1", JPEG);
}
const storedMarker = (id: string) => state.tables.markers.find((m) => m.id === id)!;

describe("plan tools", () => {
  beforeEach(() => addPlanFixtures());

  it("list_floors: live floors in order with device counts and scale", async () => {
    const r = await call("list_floors", { job_id: "p1" });
    const floors = r.data.floors as unknown as { id: string; name: string; floor_number: number; device_count: number; scale_set: boolean }[];
    expect(floors.map((f) => [f.id, f.name, f.floor_number])).toEqual([["s1", "Level 1", 1], ["s3", "2nd floor", 2], ["s4", "Outdoor", 3]]);
    expect(floors[0].device_count).toBe(7); // m1 + count pin of 4 + m3 + m6 (not deleted m5)
    expect(floors.map((f) => f.scale_set)).toEqual([false, true, false]);
    expect((await call("list_floors", { job_id: "nope" })).isError).toBe(true);
  });

  it("list_device_types: the app's catalog with the new outdoor items and products; prices for the office only", async () => {
    const r = await call("list_device_types", {});
    const types = r.data.device_types as unknown as { id: string; code: string; category: string; outdoor: boolean; default_cable: string; kind: string; unit_price?: number; products: { id: string; name: string; unit_price?: number }[] }[];
    const by = (id: string) => types.find((d) => d.id === id)!;
    expect(by("cam-indoor")).toMatchObject({ code: "C", outdoor: false });
    expect(by("cam-outdoor")).toMatchObject({ code: "OC", outdoor: true });
    expect(by("wap")).toMatchObject({ code: "W", category: "network" });
    expect(by("speaker-outdoor")).toMatchObject({ code: "OSP", category: "audio", outdoor: true, default_cable: "16/4 speaker" });
    expect(by("landscape-light")).toMatchObject({ code: "LL", category: "lighting", outdoor: true, kind: "device" });
    expect(by("led-ceiling").kind).toBe("led");
    expect(by("wap").products.map((p) => [p.name, p.unit_price])).toEqual([["eero 6", 99], ["eero 7", 169], ["Ubiquiti U7 Pro", 189]]);
    // Codes and label prefixes stay unique.
    const deviceCodes = types.filter((d) => d.kind === "device").map((d) => d.code);
    expect(new Set(deviceCodes).size).toBe(deviceCodes.length);
    const speakers = await call("list_device_types", { search: "speaker" });
    expect((speakers.data.device_types as unknown as { id: string }[]).map((d) => d.id)).toEqual(["speaker", "speaker-outdoor"]);
    const lighting = await call("list_device_types", { category: "lighting" });
    expect((lighting.data.device_types as unknown as { id: string }[]).map((d) => d.id)).toContain("landscape-light");

    state.role = "tech";
    state.calls = [];
    const tech = await call("list_device_types", {});
    const wap = (tech.data.device_types as unknown as { id: string; unit_price?: number; products: { unit_price?: number }[] }[]).find((d) => d.id === "wap")!;
    expect(wap.unit_price).toBeUndefined();
    expect(wap.products[0].unit_price).toBeUndefined();
    expect(state.calls.some((c) => c.url.includes("_prices"))).toBe(false);
  });

  it("the new built-in items reach older catalogs once, after their items", () => {
    const old = seedCatalog().filter((d) => !OUTDOOR_SEED_IDS.includes(d.id));
    const add = builtInAdditions(old);
    expect(add.map((d) => d.id)).toEqual(expect.arrayContaining(OUTDOOR_SEED_IDS));
    expect(add.find((d) => d.id === "speaker-outdoor")).toMatchObject({ name: "Outdoor speaker", symbol: "OSP", abbrev: "OSPK", defaultMount: "exterior", updatedAt: new Date(0).toISOString() });
    expect(builtInAdditions([...old, ...add])).toEqual([]);
  });

  it("get_floor_plan: the pins as text and the plan as an MCP image block; floors by name, any wording", async () => {
    const r = await call("get_floor_plan", { job_id: "p1", floor: "first floor" });
    expect(r.isError).toBeFalsy();
    expect(r.content).toHaveLength(2);
    expect(r.content[0]).toMatchObject({ type: "text" });
    expect(r.content[1]).toEqual({ type: "image", data: Buffer.from(JPEG).toString("base64"), mimeType: "image/jpeg" });
    expect(r.data.image).toBe("included");
    const pins = r.data.pins as unknown as Pin[];
    expect(pins.map((p) => p.id).sort()).toEqual(["m1", "m2", "m3", "m6"]);
    expect(pins.find((p) => p.id === "m2")).toMatchObject({ code: "C", count: 4, x: 0.5, y: 0.5, room: "Kitchen" });
    // The image is read as the person, from the plans bucket.
    const img = state.calls.find((c) => c.url.includes("/storage/v1/object/authenticated/plans/p1/i1"))!;
    expect(img.auth).toBe(`Bearer ${token}`);

    for (const name of ["2nd floor", "second floor", "Floor 2", "s3", "2ND FLOOR"]) {
      const f = await call("get_floor_plan", { job_id: "p1", floor: name });
      expect((f.data.floor as { id: string }).id, name).toBe("s3");
      expect(f.data.image).toBe("missing"); // not uploaded: text only
      expect(f.content).toHaveLength(1);
    }
    expect(((await call("get_floor_plan", { job_id: "p1", floor: "outside" })).data.floor as { id: string }).id).toBe("s4");
    const bad = await call("get_floor_plan", { job_id: "p1", floor: "Attic" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Level 1.*2nd floor.*Outdoor/);

    // After a revision image_path can still name the old drawing: only trusted when it is this image's (as sync.ts does).
    state.tables.sheets[0].image_path = "p1/old-drawing";
    state.files.set("plans/p1/old-drawing", new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const cur = await call("get_floor_plan", { job_id: "p1", floor: "s1" });
    expect(cur.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(planImagePath("p1", { imageId: "i1", imagePath: "p1/old-drawing" })).toBe("p1/i1");
    expect(planImagePath("p1", { imageId: "i1", imagePath: "other/i1" })).toBe("other/i1");

    state.files.set("plans/p1/i1", new Uint8Array(MAX_IMAGE_BYTES + 1));
    const big = await call("get_floor_plan", { job_id: "p1", floor: "s1" });
    expect(big.data.image).toBe("too_big");
    expect(big.content).toHaveLength(1);
  });

  it("add_pins: types by code or name, products, count and tentative pins, labels like the app, x/y kept", async () => {
    const before = JSON.stringify(state.tables.markers);
    const r = await call("add_pins", {
      job_id: "p1",
      floor: "Level 1",
      request_id: "walk-1",
      pins: [
        { type: "C", x: 0.25, y: 0.75, room: " Garage " },
        { type: "indoor camera", x: 0.3, y: 0.7, room: "Garage" },
        { type: "W", x: 0.5, y: 0.2, product: "eero 6", room: "Hall" },
        { type: "outdoor speaker", x: 0.1, y: 0.95, count: 2, tentative: true, notes: "Client to decide" },
        { type: "cam-outdoor", x: 0.05, y: 0.05, count: 1, mount: "wall" },
      ],
    });
    expect(r.isError).toBeFalsy();
    expect(r.data.created).toBe(true);
    const pins = r.data.pins as unknown as Pin[];
    expect(pins.map((p) => [p.type_id, p.label])).toEqual([["cam-indoor", "CAM-1-05"], ["cam-indoor", "CAM-1-06"], ["wap", "WAP-1-01"], ["speaker-outdoor", "OSPK-1-01"], ["cam-outdoor", "OCAM-1-01"]]);
    expect(pins[0]).toMatchObject({ x: 0.25, y: 0.75, room: "Garage", count: 1, tentative: false, staged: false });
    expect(pins[2].product).toEqual({ id: "prod-e6", name: "eero 6", chosen_on: "pin" });
    expect(pins[3]).toMatchObject({ count: 2, tentative: true });
    expect(pins[0].id).toBe(await pinId(USER, "p1", "walk-1", 0));
    // Stored in the app's shape: defaults like the editor's addMarker, every synced column there.
    const row = storedMarker(pins[3].id);
    for (const col of Object.values(TABLES.markers.columns)) expect(row, col).toHaveProperty(col);
    expect(row).toMatchObject({ project_id: "p1", sheet_id: "s1", device_type_id: "speaker-outdoor", mount: "exterior", wire_type: "16/4 speaker", closet_id: "c1", count: 2, tentative: true, notes: "Client to decide", product_id: null, deleted: false, photo_id: null });
    expect(storedMarker(pins[4].id)).toMatchObject({ count: null, mount: "wall" });
    // Existing pins untouched.
    expect(JSON.stringify(state.tables.markers.slice(0, JSON.parse(before).length))).toBe(before);

    // A retry returns the same pins and adds nothing.
    const n = state.tables.markers.length;
    const again = await call("add_pins", { job_id: "p1", floor: "Level 1", request_id: "walk-1", pins: [{ type: "C" }, { type: "C" }, { type: "W" }, { type: "OSP" }, { type: "OC" }] });
    expect(again.data.created).toBe(false);
    expect((again.data.pins as unknown as Pin[]).map((p) => [p.id, p.label, p.x])).toEqual(pins.map((p) => [p.id, p.label, p.x]));
    expect((again.data.pins as unknown as Pin[]).some((p) => "staged" in p)).toBe(false);
    expect(again.data.note).not.toMatch(/staging row/);
    expect(state.tables.markers.length).toBe(n);
    // …but not for different pins.
    expect((await call("add_pins", { job_id: "p1", floor: "Level 1", request_id: "walk-1", pins: [{ type: "W" }] })).text).toMatch(/already used/);
    // The tool's insert never overwrites (on_conflict + ignore-duplicates).
    const post = state.calls.find((c) => c.method === "POST" && c.url.includes("/rest/v1/markers"))!;
    expect(post.url).toContain("on_conflict=id");
  });

  it("add_pins: pins without x/y go in a staging row along the top edge, clear of each other and of pins already there", async () => {
    const first = await call("add_pins", { job_id: "p1", floor: "2nd floor", request_id: "stage-1", pins: Array.from({ length: 30 }, () => ({ type: "W" })) });
    const pins = first.data.pins as unknown as Pin[];
    expect(pins.every((p) => p.staged)).toBe(true);
    expect(first.data.note).toMatch(/drag them into place in the app/);
    for (const p of pins) {
      expect(p.x).toBeGreaterThanOrEqual(0.03);
      expect(p.x).toBeLessThanOrEqual(0.97);
      expect(p.y).toBeGreaterThanOrEqual(0.03);
      expect(p.y).toBeLessThan(0.4);
    }
    // 2000 × 1000 px: the same spacing in pixels across and down.
    expect(pins[0]).toMatchObject({ x: 0.04, y: 0.08 });
    expect(pins[1].x - pins[0].x).toBeCloseTo(0.06);
    expect(pins[15].y).toBe(pins[0].y);
    expect(pins[16]).toMatchObject({ x: 0.04 });
    expect(pins[16].y).toBeCloseTo(0.08 + 0.16);
    const second = await call("add_pins", { job_id: "p1", floor: "2nd floor", request_id: "stage-2", pins: [{ type: "W" }] });
    const p = (second.data.pins as unknown as Pin[])[0];
    expect(pins.some((q) => q.x === p.x && q.y === p.y)).toBe(false);
    expect(p.label).toBe("WAP-2-31");
    expect(stagingSpots(3, { width: 0, height: 0 }, [])).toHaveLength(3);
  });

  it("add_pins: unclear or wrong input is refused before anything is written", async () => {
    const n = state.tables.markers.length;
    const amb = await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "W" }, { type: "camera" }] });
    expect(amb.isError).toBe(true);
    expect(amb.text).toMatch(/pins\[1\].*more than one device type.*cam-indoor.*cam-outdoor/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "LED strip — furniture" }] })).text).toMatch(/drawn as runs/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "W", product: "Meraki" }] })).text).toMatch(/eero 6.*eero 7.*U7 Pro/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "W", x: 0.5 }] })).text).toMatch(/both x and y/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [] })).text).toMatch(/empty/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "W", x: 1.5, y: 0 }] })).text).toMatch(/at most 1/);
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: Array.from({ length: 101 }, () => ({ type: "W" })) })).text).toMatch(/more than 100/);
    expect((await call("add_pins", { job_id: "p1", floor: "s2", request_id: "x", pins: [{ type: "W" }] })).text).toMatch(/No floor/); // deleted floor
    expect(state.tables.markers.length).toBe(n);
    state.lapsed = true;
    expect((await call("add_pins", { job_id: "p1", floor: "s1", request_id: "x", pins: [{ type: "W" }] })).text).toMatch(/read-only/);
    expect(resolveType("wi-fi access point", seedCatalog()).id).toBe("wap");
    expect(resolveType("Outdoor cameras", seedCatalog()).id).toBe("cam-outdoor");
    expect(resolveType("wifi", seedCatalog()).id).toBe("wap");
  });

  it("update_pins: only the given fields change, with the app's edit stamp; home runs follow; nothing is deleted", async () => {
    state.tables.runs.push(toRemote("runs", { id: "hr1", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.5, 0.5, 0.9, 0.5, 0.9, 0.9], markerId: "m1", closetId: "c1", wireType: "Cat6", createdAt: ts, updatedAt: ts }));
    storedMarker("m1").closet_id = "c1";
    // A stored copy stamped later than now (another device's clock): the edit goes just after it.
    const future = new Date(Date.now() + 86_400_000).toISOString();
    storedMarker("m1").updated_at = future;
    const r = await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", x: 0.2, y: 0.3, room: "Office" }, { pin_id: "m3", product: "U7 Pro", tentative: false }] });
    expect(r.isError).toBeFalsy();
    const m1 = storedMarker("m1");
    expect(m1).toMatchObject({ x: 0.2, y: 0.3, room: "Office", label: "m1", mount: "ceiling", device_type_id: "cam-indoor", deleted: false });
    expect(m1.updated_at).toBe(new Date(Date.parse(future) + 1).toISOString());
    expect(storedMarker("m3")).toMatchObject({ product_id: "prod-u7", tentative: false });
    const run = state.tables.runs.find((x) => x.id === "hr1")!;
    expect(run.points).toEqual([0.2, 0.3, 0.9, 0.3, 0.9, 0.9]);
    expect(r.data.note).toMatch(/home run/);
    // Only the changed columns were sent.
    const patches = state.calls.filter((c) => c.method === "PATCH" && c.url.includes("/rest/v1/markers"));
    expect(Object.keys(JSON.parse(patches[0].body!)).sort()).toEqual(["room", "updated_at", "x", "y"]);

    // Same values again: nothing is written.
    state.calls = [];
    const same = await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", x: 0.2, y: 0.3, room: "Office" }] });
    expect(same.data.unchanged).toEqual(["m1"]);
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);

    // count 1 makes a normal pin; a type change clears the pin's own product; product null clears it.
    await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m2", count: 1 }, { pin_id: "m3", type: "C" }] });
    expect(storedMarker("m2").count).toBeNull();
    expect(storedMarker("m3")).toMatchObject({ device_type_id: "cam-indoor", product_id: null });
  });

  it("update_pins: loop_from by label; the spot loses its cable and home run; list_pins shows it; null ends it", async () => {
    state.tables.runs.push(toRemote("runs", { id: "hr6", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.3, 0.3, 0.9, 0.3, 0.9, 0.9], markerId: "m6", closetId: "c1", wireType: "Cat6", createdAt: ts, updatedAt: ts }));
    storedMarker("m6").closet_id = "c1";
    storedMarker("m1").install = { status: "roughed", by: "Aziz", at: ts, history: [] };
    const r = await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m6", loop_from: "M1" }] });
    expect(r.isError).toBeFalsy();
    expect(storedMarker("m6")).toMatchObject({ loop_from: "m1", wire_type: "None", wires: null, closet_id: "c1" });
    expect(state.tables.runs.find((x) => x.id === "hr6")!.deleted).toBe(true);
    const list = await call("list_pins", { job_id: "p1" });
    const pins = list.data.pins as unknown as { id: string; loop_from: { id: string; label: string } | null; cables: string[] }[];
    expect(pins.find((p) => p.id === "m6")).toMatchObject({ loop_from: { id: "m1", label: "m1" }, cables: [] });
    // A circle, itself, or an unknown pin is refused.
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", loop_from: "m6" }] })).text).toMatch(/circle/);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", loop_from: "m1" }] })).text).toMatch(/itself/);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", loop_from: "nope" }] })).text).toMatch(/no pin "nope" on this floor/);
    await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m6", loop_from: null }] });
    expect(storedMarker("m6")).toMatchObject({ loop_from: null, wire_type: "Cat6" });

    // A label's first word finds the pin ("S14" for "S14 Master bed wall LED").
    storedMarker("m1").label = "S14 Master bed wall LED";
    await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m6", loop_from: "s14" }] });
    expect(storedMarker("m6").loop_from).toBe("m1");

    // Deleting the first spot: the looped spot takes the zone's cable (preview shows it first).
    const pv = await call("delete_pins", { job_id: "p1", pin_ids: ["m1"], preview: true });
    expect(pv.data.looped_spots_would_change).toEqual([{ id: "m6", label: "CAM-1-04", cables: ["Cat6"] }]);
    expect(storedMarker("m6").loop_from).toBe("m1");
    const del = await call("delete_pins", { job_id: "p1", pin_ids: ["m1"] });
    expect(del.data.note).toMatch(/Kept 1 looped spot/);
    expect(storedMarker("m6")).toMatchObject({ loop_from: null, wire_type: "Cat6" });
  });

  it("update_pins and add_pins: closet by id or name; the home run follows; new pins default to where their kind runs", async () => {
    state.tables.closets.push(toRemote("closets", { id: "c2", projectId: "p1", sheetId: "s3", kind: "equipment", x: 0.5, y: 0.5, name: "2nd floor laundry room", createdAt: ts, updatedAt: ts }));
    state.tables.runs.push(toRemote("runs", { id: "hr1", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.5, 0.5, 0.9, 0.5, 0.9, 0.9], markerId: "m1", closetId: "c1", wireType: "Cat6", createdAt: ts, updatedAt: ts }));
    for (const id of ["m1", "m3", "m6"]) storedMarker(id).closet_id = "c1";
    const r = await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", closet: "2nd Floor  laundry room" }] });
    expect(r.isError).toBeFalsy();
    expect(storedMarker("m1").closet_id).toBe("c2");
    const run = state.tables.runs.find((x) => x.id === "hr1")!;
    expect(run.closet_id).toBe("c2");
    expect(run.points).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", closet: "Garage" }] })).text).toMatch(/no closet "Garage" on this job/);
    await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", closet: "c1" }] });
    expect(storedMarker("m1").closet_id).toBe("c1");

    // A camera on a floor without its own closet goes where the job's cameras run, not to the first equipment closet.
    const add = await call("add_pins", { job_id: "p1", floor: "Outdoor", request_id: "cl1", pins: [{ type: "C" }, { type: "C", closet: "2nd floor laundry room" }] });
    expect(add.isError).toBeFalsy();
    const made = state.tables.markers.filter((m) => m.sheet_id === "s4");
    expect(made.map((m) => m.closet_id)).toEqual(["c1", "c2"]);
  });

  it("update_pins: refuses pins of other jobs, deleted pins, deletes and verified devices for technicians", async () => {
    const before = JSON.stringify(state.tables.markers);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "other", x: 0.1, y: 0.1 }] })).text).toMatch(/no pin with this id on this job/);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m5", room: "x" }] })).text).toMatch(/deleted in the app/);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", deleted: true }] })).text).toMatch(/deleted is not a known field/);
    // One bad entry: nothing at all is written.
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", room: "Den" }, { pin_id: "nope", room: "Den" }] })).isError).toBe(true);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", room: "A" }, { pin_id: "m1", room: "B" }] })).text).toMatch(/twice/);
    expect(JSON.stringify(state.tables.markers)).toBe(before);

    storedMarker("m1").install = { status: "verified", history: [] };
    state.role = "tech";
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", room: "Den" }] })).text).toMatch(/verified/);
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m2", room: "Den" }] })).isError).toBeFalsy();
    state.role = "owner";
    expect((await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", room: "Den" }] })).isError).toBeFalsy();
  });

  it("update_pins: when the database keeps a newer copy, the pin is reported as not changed", async () => {
    state.tables.markers.find((m) => m.id === "m1")!.updated_at = "2999-01-01T00:00:00.000Z";
    const f = env.fetchImpl!;
    // Simulate another device's edit landing between our read and our write.
    env.fetchImpl = async (input, init) => {
      if ((init?.method ?? "GET") === "PATCH") storedMarker("m1").updated_at = "3000-01-01T00:00:00.000Z";
      return f(input, init);
    };
    const r = await call("update_pins", { job_id: "p1", updates: [{ pin_id: "m1", room: "Den" }] });
    expect(r.data.not_changed).toEqual(["m1"]);
    expect(storedMarker("m1").room).toBe("Kitchen");
  });

  it("edit stamps match the app's (db.ts editStamp)", () => {
    const now = "2026-12-01T10:00:00.000Z";
    for (const prev of [undefined, "", "2026-11-30T10:00:00.000Z", now, "2026-12-02T10:00:00.000Z"]) expect(editStampAfter(prev, now)).toBe(editStamp(prev, now));
    expect(floorKey("First Floor")).toBe(floorKey("1st floor"));
    expect(floorKey("Level 2")).toBe("2");
    expect(floorKey("Basement")).toBe("basement");
  });

  it("set_job_product: the job's product for a type, used by every pin without its own; office only", async () => {
    const r = await call("set_job_product", { job_id: "p1", type: "W", product: "eero 7" });
    expect(r.isError).toBeFalsy();
    expect(r.data).toMatchObject({ changed: true, product: { id: "prod-e7", name: "eero 7" }, devices_using_it: 1 });
    const row = state.tables.projects.find((p) => p.id === "p1")!;
    expect(row.product_choices).toEqual({ wap: "prod-e7" });
    expect(Date.parse(String(row.updated_at))).toBeGreaterThan(Date.parse(ts));
    const est = await call("get_job_estimate", { job_id: "p1" });
    expect((est.data.lines as unknown as { key: string }[]).map((l) => l.key)).toContain("optprod:prod-e7");
    expect((await call("set_job_product", { job_id: "p1", type: "wap", product: "prod-e7" })).data.changed).toBe(false);
    expect((await call("set_job_product", { job_id: "p1", type: "wap" })).text).toMatch(/product is required/);
    await call("set_job_product", { job_id: "p1", type: "wap", product: null });
    expect(state.tables.projects.find((p) => p.id === "p1")!.product_choices).toBeNull();
    expect((await call("set_job_product", { job_id: "p1", type: "W", product: "Ubiquiti U7 Pro Max" })).isError).toBe(true);
    state.role = "tech";
    expect((await call("set_job_product", { job_id: "p1", type: "W", product: "eero 7" })).text).toMatch(/technician/);
  });

  it("create_draft_quote: alternatives are priced optional lines under Options; the total doesn't change", async () => {
    const plain = await call("create_draft_quote", { job_id: "p1", request_id: "q-plain" });
    const r = await call("create_draft_quote", { job_id: "p1", request_id: "q-alt", alternatives: [{ type: "W", product: "eero 6", note: "Lower cost" }] });
    expect(r.isError).toBeFalsy();
    const q = r.data.quote as unknown as { total: number; optional_total: number; lines: { section?: string; description?: string; details?: string; qty?: number; unit_price?: number; optional?: boolean }[] };
    expect(q.total).toBe((plain.data.quote as unknown as { total: number }).total);
    const at = q.lines.findIndex((l) => l.section === "Options");
    expect(at).toBeGreaterThan(0);
    // Job pricing: markup 20 %, labor separate. One W pin on the plans.
    expect(q.lines.slice(at + 1)).toEqual([
      expect.objectContaining({ description: "Option: eero 6 — Ceiling AP", qty: 1, unit_price: 118.8, optional: true, details: "In place of the quoted Ceiling AP, same quantity (1). Lower cost" }),
      expect.objectContaining({ description: "Option: labor — eero 6", qty: 1, unit_price: 40, optional: true }),
    ]);
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "q-bad", alternatives: [{ type: "speaker-outdoor", product: "eero 6" }] })).isError).toBe(true);
    expect((await call("create_draft_quote", { job_id: "p1", request_id: "q-bad2", alternatives: [{ type: "W", product: "Sonos" }] })).text).toMatch(/alternatives\[0\]/);
  });
});

describe("helpers", () => {
  it("appendExtraLines adds to an existing Additional items section", () => {
    const lines: DocLine[] = [
      { id: "h1", kind: "section", description: "Security", qty: 0, unitPrice: 0, taxable: false },
      { id: "a", description: "Cam", qty: 1, unitPrice: 1, taxable: true },
      { id: "h2", kind: "section", description: "Additional items", qty: 0, unitPrice: 0, taxable: false },
      { id: "b", description: "Old", qty: 1, unitPrice: 1, taxable: true },
      { id: "h3", kind: "section", description: "Labor", qty: 0, unitPrice: 0, taxable: false },
    ];
    const out = appendExtraLines(lines, [{ description: " New ", qty: 1, unit_price: 2.345 }]);
    expect(out.map((l) => l.description)).toEqual(["Security", "Cam", "Additional items", "Old", "New", "Labor"]);
    expect(out[4]).toMatchObject({ unitPrice: 2.35, unit: "each", taxable: true, kind: "item" });
  });

  it("search text and id lists can't break out of PostgREST filters", () => {
    expect(searchTerm("a,b)(c*d\\e\"f:g%_h")).toBe("a b c d e f g h");
    expect(searchTerm(undefined)).toBe("");
    expect(decodeURIComponent(inList(['a"b', "c,d"]))).toBe('in.("a\\"b","c,d")');
  });
});
