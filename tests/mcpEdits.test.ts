// The Claude connector's deleting and editing tools (docs/mcp-connector.md): delete_pins, update_draft_quote,
// delete_draft_quote and set_estimate_prices, against the in-memory Supabase (tests/helpers/fakeSupabase.ts). Checks
// that they do what the app does (store.ts deleteMarkers, the quote editor + withTotals, upsertEstimateLine /
// removeEstimateOverride), refuse what the app and RLS refuse, and that preview writes nothing.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { documentTotals } from "@/lib/documents";
import { projectEstimate } from "@/lib/estimate";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { handleMcpPost, resetAuthServerCache, type McpEnv } from "@/lib/server/mcp/http";
import { resetJwksCache } from "@/lib/server/mcp/token";
import { applyQuoteEdit } from "@/lib/server/mcp/editTools";
import { toLocal, toRemote } from "@/lib/syncMap";
import type { DeviceType, DocLine, EstimateLine, PricingSettings, Project, SalesDoc } from "@/lib/types";
import { ANON, claimsFor, fakeSupabase, makeKeys, newState, OWNER, SB_URL, signToken, SITE, type FakeState } from "./helpers/fakeSupabase";

const ts = "2026-12-01T10:00:00.000Z";
const project: Project = { id: "p1", clientName: "Acme Homes", address: "1 Main St", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts };
const sheet = { id: "s1", projectId: "p1", name: "Level 1", pageNumber: 1, order: 0, imageId: "i1", width: 100, height: 100, createdAt: ts, updatedAt: ts };
const marker = (id: string, deviceTypeId: string, extra: Record<string, unknown> = {}) => ({
  id, projectId: "p1", sheetId: "s1", deviceTypeId, x: 0.5, y: 0.5, label: id, room: "Kitchen", mount: "ceiling", wireType: "Cat6", notes: "", createdAt: ts, updatedAt: ts, ...extra,
});
const markers = [marker("m1", "cam-indoor", { closetId: "c1" }), marker("m2", "cam-indoor", { count: 4 }), marker("m3", "wap", { tentative: true }), marker("m5", "cam-indoor", { deleted: true }), marker("other", "cam-indoor", { projectId: "p2" })];
const runs = [
  { id: "hr1", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.5, 0.5, 0.9, 0.9], markerId: "m1", closetId: "c1", wireType: "Cat6", typedFt: 40, createdAt: ts, updatedAt: ts },
  { id: "hr2", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.5, 0.5, 0.9, 0.9], markerId: "m2", closetId: "c1", wireType: "Cat6", typedFt: 30, createdAt: ts, updatedAt: ts },
  { id: "r9", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.1, 0.1, 0.2, 0.2], typedFt: 10, wireType: "Cat6", createdAt: ts, updatedAt: ts },
];
const estimateLines: EstimateLine[] = [{ id: "p1:custom:abc", projectId: "p1", key: "custom:abc", description: "Permit", qty: 1, unitPrice: 150, sort: 1, updatedAt: ts }];
const pricingSection = { markupPct: 10, taxPct: 8, laborMode: "separate", wirePrices: { Cat6: 0.5 }, includeTentative: false, currency: "USD" };

function tables(): FakeState["tables"] {
  return {
    projects: [{ ...toRemote("projects", project as never), owner_id: OWNER }, { ...toRemote("projects", { ...project, id: "p2" } as never), owner_id: OWNER }],
    sheets: [toRemote("sheets", sheet)],
    markers: markers.map((m) => toRemote("markers", m)),
    runs: runs.map((r) => toRemote("runs", r)),
    closets: [toRemote("closets", { id: "c1", projectId: "p1", sheetId: "s1", kind: "equipment", x: 0.9, y: 0.9, name: "Closet", createdAt: ts, updatedAt: ts })],
    estimate_lines: estimateLines.map((l) => toRemote("estimateLines", l as never)),
    device_types: [],
    device_type_prices: [
      { owner_id: OWNER, device_type_id: "cam-indoor", unit_price: 100, labor_price: 20, billdu_product_id: null, updated_at: ts },
      { owner_id: OWNER, device_type_id: "wap", unit_price: 80, labor_price: 10, billdu_product_id: null, updated_at: ts },
    ],
    products: [],
    product_prices: [],
    project_finance: [],
    document_settings: [{ config: {}, preferences: { pricing: { value: pricingSection, updatedAt: ts } } }],
    company_settings: [{ business_name: "Acme LV", preferences: {} }],
    sales_documents: [],
  };
}

let keys: Awaited<ReturnType<typeof makeKeys>>;
let state: FakeState;
let env: McpEnv;
let token: string;
beforeAll(async () => {
  keys = await makeKeys();
});
beforeEach(async () => {
  resetRateLimits();
  resetJwksCache();
  resetAuthServerCache();
  state = newState(tables());
  token = await signToken(keys.pair.privateKey, claimsFor());
  env = { supabaseUrl: SB_URL, anonKey: ANON, site: SITE, fetchImpl: fakeSupabase(state, keys.jwk), limit: async () => ({ ok: true, retryAfter: 0 }), log: () => undefined };
});

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(name: string, args: Record<string, unknown>) {
  const req = new Request(`${SITE}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const body = (await (await handleMcpPost(req, env)).json()) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: Any } };
  return { isError: body.result.isError, text: body.result.content[0].text, data: (body.result.structuredContent ?? {}) as Any };
}
const row = (table: string, id: string) => state.tables[table].find((r) => r.id === id)!;
const writes = () => state.calls.filter((c) => c.method !== "GET" && c.url.includes("/rest/v1/") && !c.url.includes("/rpc/"));

// ---------------------------------------------------------------- delete_pins

describe("delete_pins", () => {
  it("soft-deletes pins like the editor: attached runs go too, the edit stamp follows the stored copy; counts drop", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    row("markers", "m1").updated_at = future;
    const before = await call("get_job", { job_id: "p1" });

    const preview = await call("delete_pins", { job_id: "p1", pin_ids: ["m1", "m5"], preview: true });
    expect(preview.isError).toBeFalsy();
    expect(preview.data.preview).toBe(true);
    expect(preview.data.would_delete.map((p: Any) => p.id)).toEqual(["m1"]);
    expect(preview.data.attached_runs_would_delete).toBe(1);
    expect(preview.data.already_deleted).toEqual(["m5"]);
    expect(writes()).toHaveLength(0);

    const r = await call("delete_pins", { job_id: "p1", pin_ids: ["m1", "m5"], reason: "Client dropped the hall camera" });
    expect(r.isError).toBeFalsy();
    expect(r.data.deleted.map((p: Any) => [p.id, p.type_id, p.room])).toEqual([["m1", "cam-indoor", "Kitchen"]]);
    expect(r.data).toMatchObject({ attached_runs_deleted: 1, already_deleted: ["m5"], reason: "Client dropped the hall camera" });
    expect(r.data.note).toMatch(/no undo/);
    expect(row("markers", "m1")).toMatchObject({ deleted: true, updated_at: new Date(Date.parse(future) + 1).toISOString(), room: "Kitchen" });
    expect(row("runs", "hr1").deleted).toBe(true);
    expect(row("runs", "hr2").deleted).toBeFalsy(); // another device's home run
    expect(row("runs", "r9").deleted).toBeFalsy();
    // Only deleted + updated_at were sent for the pin.
    const pinPatch = state.calls.find((c) => c.method === "PATCH" && c.url.includes("/rest/v1/markers"))!;
    expect(Object.keys(JSON.parse(pinPatch.body!)).sort()).toEqual(["deleted", "updated_at"]);

    const after = await call("get_job", { job_id: "p1" });
    expect(after.data.total.device_count).toBe(before.data.total.device_count - 1);

    // Again: idempotent, nothing written.
    state.calls = [];
    const again = await call("delete_pins", { job_id: "p1", pin_ids: ["m1"] });
    expect(again.data.already_deleted).toEqual(["m1"]);
    expect(writes()).toHaveLength(0);
  });

  it("refuses pins of another job and, for technicians, verified devices; nothing is written", async () => {
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m2", "other"] })).text).toMatch(/no pin with this id on this job/);
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m2", "m2"] })).text).toMatch(/twice/);
    expect((await call("delete_pins", { job_id: "p1", pin_ids: [] })).isError).toBe(true);
    row("markers", "m1").install = { status: "verified", history: [] };
    state.role = "tech";
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m2", "m1"] })).text).toMatch(/verified/);
    expect(writes()).toHaveLength(0);
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m2"] })).isError).toBeFalsy();
    expect(row("markers", "m2").deleted).toBe(true);
    state.role = "owner";
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m1"] })).isError).toBeFalsy();
  });

  it("a lapsed company is read-only", async () => {
    state.lapsed = true;
    expect((await call("delete_pins", { job_id: "p1", pin_ids: ["m2"] })).text).toMatch(/read-only/);
  });
});

// ---------------------------------------------------------------- draft quotes

async function draft() {
  const r = await call("create_draft_quote", { job_id: "p1", request_id: "q-1" });
  expect(r.isError).toBeFalsy();
  return r.data.quote as Any;
}
const storedDoc = (id: string) => toLocal("salesDocs", row("sales_documents", id)) as unknown as SalesDoc;

describe("update_draft_quote", () => {
  it("edits, deletes, adds and moves lines; totals are the app's; get_quote shows line ids", async () => {
    const q = await draft();
    const items = q.lines.filter((l: Any) => !l.section);
    const cam = items.find((l: Any) => /Indoor camera/i.test(l.description) && !/Labor/.test(l.description));
    const labor = items.find((l: Any) => /^Labor/.test(l.description));
    expect(cam.line_id).toBeTruthy();
    const firstHeading = q.lines.find((l: Any) => l.section);

    const preview = await call("update_draft_quote", { quote_id: q.id, preview: true, changes: [{ op: "update", line_id: cam.line_id, unit_price: 99 }] });
    expect(preview.data.preview).toBe(true);
    expect(preview.data.after.total).not.toBe(preview.data.before.total);
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);

    const r = await call("update_draft_quote", {
      quote_id: q.id,
      request_id: "e-1",
      title: "Matches the price sent",
      discount: { type: "fixed", value: 50 },
      changes: [
        { op: "update", line_id: cam.line_id, unit_price: 99, description: "Indoor camera (as quoted)" },
        { op: "delete", line_id: labor.line_id },
        { op: "add", description: "Programming", qty: 2, unit_price: 85, unit: "hr" },
        { op: "add", description: "Site visit", qty: 1, unit_price: 0, section: "Visits" },
        { op: "delete", line_id: firstHeading.line_id },
      ],
    });
    expect(r.isError, r.text).toBeFalsy();
    expect(r.data.changed).toBe(true);
    const doc = storedDoc(q.id);
    expect(doc.status).toBe("draft");
    expect(doc.title).toBe("Matches the price sent");
    const camLine = doc.lines.find((l) => l.id === cam.line_id)!;
    expect(camLine).toMatchObject({ unitPrice: 99, description: "Indoor camera (as quoted)" });
    expect(camLine.key).toBeTruthy(); // still tied to its estimate line
    expect(doc.lines.some((l) => l.id === labor.line_id)).toBe(false);
    // The heading went alone: its lines are still there.
    expect(doc.lines.some((l) => l.id === firstHeading.line_id)).toBe(false);
    expect(doc.lines.some((l) => l.id === cam.line_id)).toBe(true);
    const titles = doc.lines.filter((l) => l.kind === "section").map((l) => l.description);
    expect(titles.slice(-2)).toEqual(["Additional items", "Visits"]);
    expect(doc.lines.at(-1)!.description).toBe("Site visit");
    // Totals as the app works them out, written to the columns the app writes.
    const t = documentTotals(doc);
    expect([doc.subtotal, doc.discountTotal, doc.taxTotal, doc.total, doc.balanceDue]).toEqual([t.subtotal, t.discountTotal, t.taxTotal, t.total, t.total]);
    expect(t.discountTotal).toBe(50);
    expect(r.data.quote.total).toBe(t.total);
    const patch = state.calls.find((c) => c.method === "PATCH" && c.url.includes("sales_documents"))!;
    expect(Object.keys(JSON.parse(patch.body!)).sort()).toEqual(["amount_paid", "balance_due", "deposit", "discount", "discount_total", "lines", "notes", "subtotal", "tax_total", "title", "total", "updated_at"]);
    expect(patch.url).toMatch(/status=eq\.draft/);
    expect(patch.url).toMatch(/updated_at=eq\./);

    // A retry with the same request_id changes nothing.
    state.calls = [];
    const again = await call("update_draft_quote", { quote_id: q.id, request_id: "e-1", changes: [{ op: "add", description: "Programming", qty: 2, unit_price: 85 }, { op: "add", description: "Site visit", qty: 1, unit_price: 0 }] });
    expect(again.data.changed).toBe(false);
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);

    // null means "not given": title, notes and discount stay.
    const kept = storedDoc(q.id);
    await call("update_draft_quote", { quote_id: q.id, title: null, notes: null, discount: null, changes: [{ op: "update", line_id: cam.line_id, qty: 2, details: null }] });
    expect(storedDoc(q.id)).toMatchObject({ title: kept.title, notes: kept.notes, discount: kept.discount });
    expect(kept.notes).toBeTruthy();

    // Move a line to the top (no section), and a deleted line is reported, not refused.
    const moved = await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "move", line_id: cam.line_id, section: "" }, { op: "delete", line_id: labor.line_id }] });
    expect(moved.data.already_gone).toEqual([labor.line_id]);
    expect(storedDoc(q.id).lines[0].id).toBe(cam.line_id);

    // The deposit: 10% of the total, as the app works it out; value 0 removes it.
    const dep = await call("update_draft_quote", { quote_id: q.id, deposit: { type: "pct", value: 10 } });
    expect(storedDoc(q.id).deposit).toEqual({ type: "pct", value: 10 });
    expect(dep.data.quote.deposit).toBe(documentTotals(storedDoc(q.id)).deposit);
    await call("update_draft_quote", { quote_id: q.id, deposit: { type: "pct", value: 0 } });
    expect(storedDoc(q.id).deposit ?? null).toBeNull();
  });

  it("refuses finalized or sent quotes, technicians, adds without request_id and bad changes; nothing is written", async () => {
    const q = await draft();
    const line = q.lines.find((l: Any) => !l.section);
    expect((await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "add", description: "x", qty: 1, unit_price: 1 }] })).text).toMatch(/request_id is required/);
    expect((await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: "nope", qty: 1 }] })).text).toMatch(/no line with this id/);
    expect((await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: line.line_id, unit_price: 1 }, { op: "update", line_id: "nope", qty: 1 }] })).isError).toBe(true);
    const heading = q.lines.find((l: Any) => l.section);
    expect((await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: heading.line_id, qty: 2 }] })).text).toMatch(/section heading/);
    expect((await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: line.line_id, unit_price: 1, deleted: true }] })).text).toMatch(/not a known field/);
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);

    state.role = "tech";
    expect((await call("update_draft_quote", { quote_id: q.id, title: "x" })).text).toMatch(/technician/);
    state.role = "owner";

    const stored = row("sales_documents", q.id);
    for (const patch of [{ status: "sent", number: "Q-0001" }, { status: "accepted", number: "Q-0001" }, { status: "draft", share_token: "tok" }]) {
      Object.assign(stored, { status: "draft", number: null, share_token: null }, patch);
      const r = await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: line.line_id, unit_price: 1 }] });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/only drafts|already has a link/);
      expect(r.text).toMatch(/new draft/);
    }
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);
    expect((await call("update_draft_quote", { quote_id: "nope", title: "x" })).text).toMatch(/No quote/);
  });

  it("checks updated_at: a change in the app meanwhile means one fresh try, then a clear error", async () => {
    const q = await draft();
    const line = q.lines.find((l: Any) => !l.section);
    const f = env.fetchImpl!;
    let bumps = 1;
    env.fetchImpl = async (input, init) => {
      if ((init?.method ?? "GET") === "PATCH" && bumps-- > 0) row("sales_documents", q.id).updated_at = `2026-12-01T11:00:0${bumps + 1}.123456+00:00`;
      return f(input, init);
    };
    const r = await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: line.line_id, unit_price: 7 }] });
    expect(r.isError, r.text).toBeFalsy();
    expect(storedDoc(q.id).lines.find((l) => l.id === line.line_id)!.unitPrice).toBe(7);

    bumps = 2;
    const r2 = await call("update_draft_quote", { quote_id: q.id, changes: [{ op: "update", line_id: line.line_id, unit_price: 8 }] });
    expect(r2.text).toMatch(/changed in the app meanwhile/);
    expect(storedDoc(q.id).lines.find((l) => l.id === line.line_id)!.unitPrice).toBe(7);
  });

  it("applyQuoteEdit: totals equal documentTotals and headings keep their lines", () => {
    const doc = { id: "d", projectId: "p1", kind: "quote", status: "draft", client: { name: "x" }, taxes: [{ id: "t", name: "Tax", rate: 10 }], currency: "USD", subtotal: 0, discountTotal: 0, taxTotal: 0, total: 0, amountPaid: 0, balanceDue: 0, source: "manual", createdAt: ts, updatedAt: ts,
      lines: [
        { id: "h1", kind: "section", description: "A", qty: 0, unitPrice: 0, taxable: false },
        { id: "a", description: "a", qty: 1, unitPrice: 10, taxable: true },
        { id: "h2", kind: "section", description: "B", qty: 0, unitPrice: 0, taxable: false },
        { id: "b", description: "b", qty: 2, unitPrice: 5, taxable: true },
      ] as DocLine[] } as unknown as SalesDoc;
    const out = applyQuoteEdit(doc, { changes: [{ op: "delete", line_id: "h2" }, { op: "update", line_id: "b", optional: true }, { op: "move", line_id: "a", section: "C" }] }, [], () => "new");
    expect(out.doc.lines.map((l) => l.id)).toEqual(["h1", "b", "new", "a"]);
    const t = documentTotals(out.doc);
    expect(out.doc.total).toBe(t.total);
    expect(t.total).toBe(11);
  });
});

describe("delete_draft_quote", () => {
  it("soft-deletes a draft only; preview and repeats write nothing", async () => {
    const q = await draft();
    const p = await call("delete_draft_quote", { quote_id: q.id, preview: true });
    expect(p.data).toMatchObject({ preview: true, would_delete: { id: q.id } });
    expect(row("sales_documents", q.id).deleted).toBe(false);
    const r = await call("delete_draft_quote", { quote_id: q.id });
    expect(r.data.deleted).toBe(true);
    expect(row("sales_documents", q.id).deleted).toBe(true);
    expect((await call("get_quote", { quote_id: q.id })).isError).toBe(true);
    expect((await call("delete_draft_quote", { quote_id: q.id })).data.deleted).toBe(false);

    const q2 = (await call("create_draft_quote", { job_id: "p1", request_id: "q-2" })).data.quote as Any;
    Object.assign(row("sales_documents", q2.id), { status: "sent", number: "Q-0009" });
    const refused = await call("delete_draft_quote", { quote_id: q2.id });
    expect(refused.text).toMatch(/only drafts can be deleted/);
    expect(row("sales_documents", q2.id).deleted).toBe(false);
    state.role = "tech";
    expect((await call("delete_draft_quote", { quote_id: q2.id })).text).toMatch(/technician/);
  });
});

// ---------------------------------------------------------------- set_estimate_prices

/** The estimate the app's Pricing step shows from the stored rows (catalog and pricing as a synced device has them). */
function appEstimate(overrides?: EstimateLine[]) {
  const catalog: DeviceType[] = seedCatalog().map((d) => (d.id === "cam-indoor" ? { ...d, unitPrice: 100, laborPrice: 20 } : d.id === "wap" ? { ...d, unitPrice: 80, laborPrice: 10 } : d));
  const pricing: PricingSettings = { ...DEFAULT_SETTINGS.pricing, ...pricingSection, laborMode: "separate", wirePrices: { ...DEFAULT_SETTINGS.pricing.wirePrices, Cat6: 0.5 } };
  const local = <T,>(t: "markers" | "runs" | "closets" | "sheets" | "estimateLines", remote: string) => state.tables[remote].filter((r) => r.project_id === "p1").map((r) => toLocal(t, r) as unknown as T);
  return projectEstimate(
    { project, sheets: local("sheets", "sheets"), markers: local("markers", "markers"), runs: local("runs", "runs"), closets: local("closets", "closets"), estimateLines: overrides ?? local("estimateLines", "estimate_lines") },
    catalog,
    [],
    pricing,
  );
}

describe("set_estimate_prices", () => {
  it("writes overrides like the Pricing step; the answer equals the app's estimate; pins don't change", async () => {
    const pins = JSON.stringify(state.tables.markers);
    const before = await call("get_job_estimate", { job_id: "p1" });
    const keys = before.data.lines.map((l: Any) => l.key);
    expect(keys).toEqual(expect.arrayContaining(["dev:cam-indoor", "opt:wap", "wire:Cat6", "custom:abc"]));

    const preview = await call("set_estimate_prices", { job_id: "p1", preview: true, lines: [{ key: "dev:cam-indoor", unit_price: 95 }] });
    expect(preview.data.preview).toBe(true);
    expect(preview.data.changed_lines).toEqual([{ key: "dev:cam-indoor", before: expect.objectContaining({ unit_price: 110 }), after: expect.objectContaining({ unit_price: 95, total: 95 * 5 }) }]);
    expect(writes()).toHaveLength(0);

    const r = await call("set_estimate_prices", {
      job_id: "p1",
      request_id: "pr-1",
      lines: [
        { key: "dev:cam-indoor", unit_price: 95, description: "Indoor camera, installed" },
        { key: "opt:wap", included: true },
        { key: "labor:cam-indoor", remove: true },
      ],
      add: [{ description: "Programming", qty: 3, unit_price: 85, unit: "hr" }],
      remove: ["custom:abc"],
    });
    expect(r.isError, r.text).toBeFalsy();
    const want = appEstimate();
    expect(r.data.total).toBe(want.total);
    // And the same estimate from overrides built by hand the way upsertEstimateLine writes them (not read back).
    const programming = r.data.added[0] as string;
    const byHand: EstimateLine[] = [
      { ...estimateLines[0], removed: true, updatedAt: "2026-12-02T00:00:00.000Z" },
      { id: "p1:dev:cam-indoor", projectId: "p1", key: "dev:cam-indoor", unitPrice: 95, description: "Indoor camera, installed", updatedAt: ts },
      { id: "p1:opt:wap", projectId: "p1", key: "opt:wap", include: true, updatedAt: ts },
      { id: "p1:labor:cam-indoor", projectId: "p1", key: "labor:cam-indoor", removed: true, updatedAt: ts },
      { id: `p1:${programming}`, projectId: "p1", key: programming, description: "Programming", qty: 3, unit: "hr", unitPrice: 85, sort: 1, updatedAt: ts },
    ];
    expect(r.data.total).toBe(appEstimate(byHand).total);
    expect(r.data.lines.map((l: Any) => [l.key, l.unit_price, l.total, l.included])).toEqual(want.lines.map((l) => [l.key, l.unitPrice, l.total, l.included]));
    expect(r.data.lines.find((l: Any) => l.key === "dev:cam-indoor")).toMatchObject({ unit_price: 95, description: "Indoor camera, installed", edited: true });
    expect(r.data.lines.some((l: Any) => l.key === "labor:cam-indoor" || l.key === "custom:abc")).toBe(false);
    expect(r.data.lines.find((l: Any) => l.description === "Programming")).toMatchObject({ qty: 3, unit_price: 85, total: 255 });
    // One row per key, id <job>:<key>, as upsertEstimateLine makes them.
    expect(row("estimate_lines", "p1:dev:cam-indoor")).toMatchObject({ key: "dev:cam-indoor", unit_price: 95, deleted: false });
    expect(row("estimate_lines", "p1:labor:cam-indoor")).toMatchObject({ removed: true });
    expect(row("estimate_lines", "p1:custom:abc")).toMatchObject({ removed: true, description: "Permit" });
    expect(JSON.stringify(state.tables.markers)).toBe(pins);

    // The same request again: the added line isn't added twice.
    const again = await call("set_estimate_prices", { job_id: "p1", request_id: "pr-1", add: [{ description: "Programming", qty: 3, unit_price: 85 }] });
    expect(again.data.total).toBe(want.total);
    expect(state.tables.estimate_lines.filter((x) => x.description === "Programming")).toHaveLength(1);

    // reset puts takeoff lines back (removeEstimateOverride: the rows are soft-deleted).
    const reset = await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", reset: true }, { key: "labor:cam-indoor", reset: true }] });
    expect(reset.isError, reset.text).toBeFalsy();
    expect(row("estimate_lines", "p1:dev:cam-indoor").deleted).toBe(true);
    expect(reset.data.lines.find((l: Any) => l.key === "dev:cam-indoor")).toMatchObject({ unit_price: 110, edited: false });
    expect(reset.data.lines.some((l: Any) => l.key === "labor:cam-indoor")).toBe(true);
    expect(reset.data.total).toBe(appEstimate().total);

    // A price again after a reset: the soft-deleted row with that id comes back, stamped after it.
    const back = await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", unit_price: 90 }] });
    expect(back.isError, back.text).toBeFalsy();
    expect(row("estimate_lines", "p1:dev:cam-indoor")).toMatchObject({ deleted: false, unit_price: 90, description: null });
    expect(back.data.total).toBe(appEstimate().total);
  });

  it("switches the job's labor mode (previewed first); lines of the new mode can be changed in the same call", async () => {
    const before = await call("get_job_estimate", { job_id: "p1" });
    expect(before.data.labor_mode).toBe("separate");
    expect(before.data.lines.some((l: Any) => l.key === "labor:cam-indoor")).toBe(true);
    const preview = await call("set_estimate_prices", { job_id: "p1", labor_mode: "combined", preview: true });
    expect(preview.data.would_set_labor_mode).toBe("combined");
    expect(preview.data.after.labor_mode).toBe("combined");
    expect(preview.data.after.lines.some((l: Any) => l.key === "labor:cam-indoor")).toBe(false);
    expect(writes()).toHaveLength(0);
    const r = await call("set_estimate_prices", { job_id: "p1", labor_mode: "combined" });
    expect(r.isError, r.text).toBeFalsy();
    expect(r.data.labor_mode).toBe("combined");
    expect(r.data.total).toBe(preview.data.after.total);
    expect(state.tables.project_finance.find((f) => f.project_id === "p1")?.pricing).toMatchObject({ laborMode: "combined" });
    // Back to separate, taking off its labor line in the same call (the key exists only in that mode).
    const back = await call("set_estimate_prices", { job_id: "p1", labor_mode: "separate", remove: ["labor:cam-indoor"] });
    expect(back.isError, back.text).toBeFalsy();
    expect(back.data.labor_mode).toBe("separate");
    expect(back.data.lines.some((l: Any) => l.key === "labor:cam-indoor")).toBe(false);
    expect(row("estimate_lines", "p1:labor:cam-indoor")).toMatchObject({ removed: true });
  });

  it("adds labor lines and pins tax per line; tax is charged only on the taxed lines, as the app works it out", async () => {
    const r = await call("set_estimate_prices", {
      job_id: "p1",
      request_id: "tax-1",
      add: [
        { description: "Pre-wire labor", qty: 2, unit_price: 100, labor: true, taxable: false },
        { description: "Rack", qty: 1, unit_price: 400 },
      ],
    });
    expect(r.isError, r.text).toBeFalsy();
    const want = appEstimate();
    expect([r.data.subtotal, r.data.taxable_subtotal, r.data.tax, r.data.total]).toEqual([want.subtotal, want.taxableSubtotal, want.tax, want.total]);
    expect(r.data.lines.find((l: Any) => l.description === "Pre-wire labor")).toMatchObject({ labor: true, taxable: false, total: 200 });
    expect(r.data.lines.find((l: Any) => l.description === "Rack")).toMatchObject({ labor: false, taxable: true });
    expect(r.data.taxable_subtotal).toBe(Math.round((r.data.subtotal - 200) * 100) / 100);
    const key = r.data.lines.find((l: Any) => l.description === "Rack").key;
    const off = await call("set_estimate_prices", { job_id: "p1", lines: [{ key, taxable: false }] });
    expect(off.data.taxable_subtotal).toBe(Math.round((r.data.taxable_subtotal - 400) * 100) / 100);
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", labor: true }] })).text).toMatch(/only be set on added lines/);
  });

  it("refuses technicians, unknown keys, included on lines that always count, reset on added lines and adds without request_id", async () => {
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:nope", unit_price: 1 }] })).text).toMatch(/no line with this key/);
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", included: false }] })).text).toMatch(/only for optional/);
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "custom:abc", reset: true }] })).text).toMatch(/no takeoff value/);
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", reset: true, unit_price: 3 }] })).text).toMatch(/reset goes alone/);
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", remove: true, unit_price: 3 }] })).text).toMatch(/remove goes alone/);
    expect((await call("set_estimate_prices", { job_id: "p1", add: [{ description: "x", qty: 1, unit_price: 1 }] })).text).toMatch(/request_id is required/);
    expect((await call("set_estimate_prices", { job_id: "p1" })).text).toMatch(/Nothing to change/);
    expect(writes()).toHaveLength(0);
    state.role = "tech";
    expect((await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "dev:cam-indoor", unit_price: 1 }] })).text).toMatch(/technician/);
    expect(writes()).toHaveLength(0);
  });

  it("a row the database kept newer is reported as not changed", async () => {
    const f = env.fetchImpl!;
    env.fetchImpl = async (input, init) => {
      if ((init?.method ?? "GET") === "POST" && String(input).includes("estimate_lines")) row("estimate_lines", "p1:custom:abc").updated_at = "3000-01-01T00:00:00.000Z";
      return f(input, init);
    };
    const r = await call("set_estimate_prices", { job_id: "p1", lines: [{ key: "custom:abc", unit_price: 200 }] });
    expect(r.data.not_changed).toEqual(["custom:abc"]);
    expect(row("estimate_lines", "p1:custom:abc").unit_price).toBe(150);
  });
});
