// The Claude connector's detail tools (docs/mcp-connector.md): search, job details and health, pins, wiring, install
// progress, tasks, photos, checklists, daily logs, forms, RFIs, the schedule, files, money (office only), the company,
// and the small writes (add_task, add_job_note, set_job_status), against the in-memory Supabase
// (tests/helpers/fakeSupabase.ts). Checks soft deletes, technicians, paging, links, and that no secret leaves.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetRateLimits } from "@/lib/server/rateLimit";
import { handleMcpPost, resetAuthServerCache, type McpEnv } from "@/lib/server/mcp/http";
import { resetJwksCache } from "@/lib/server/mcp/token";
import { resolveAssignee } from "@/lib/server/mcp/fieldTools";
import { compact } from "@/lib/server/mcp/rpc";
import { stableId } from "@/lib/server/mcp/context";
import { toRemote } from "@/lib/syncMap";
import type { SyncTable } from "@/lib/db";
import { ANON, claimsFor, fakeSupabase, makeKeys, newState, OWNER, SB_URL, signToken, SITE, USER, type FakeState } from "./helpers/fakeSupabase";

type Rec = Record<string, unknown>;
const ts = "2026-12-01T10:00:00.000Z";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const SECRET = "SECRET-LINK-TOKEN-123";
const SIGNATURE = "data:image/png;base64,SIGNATUREBYTES";

const r = (table: SyncTable, rows: Rec[]) => rows.map((x) => toRemote(table, { createdAt: ts, updatedAt: ts, ...x }));

function tables(): FakeState["tables"] {
  return {
    projects: [
      { ...toRemote("projects", { id: "p1", clientName: "Acme Homes", clientEmail: "jane@acme.test", clientPhone: "555-0100", address: "1 Main St", status: "estimate", labels: ["Pre-wire"], notes: "Gate code 1234", productChoices: { wap: "prod-e7" }, billduDocs: [], createdAt: ts, updatedAt: ts } as never), owner_id: OWNER },
      { ...toRemote("projects", { id: "p2", clientName: "Beta Builders", address: "9 Oak Ave", status: "approved", billduDocs: [], createdAt: ts, updatedAt: ts } as never), owner_id: OWNER },
      { ...toRemote("projects", { id: "p3", clientName: "Gone Job", address: "Nowhere", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts, deleted: true } as never), owner_id: OWNER },
    ],
    sheets: r("sheets", [
      { id: "s1", projectId: "p1", name: "1st floor", pageNumber: 1, order: 0, imageId: "i1", width: 1000, height: 800, pxPerFt: 10 },
      { id: "s2", projectId: "p1", name: "Basement", pageNumber: 2, order: 1, imageId: "i2", width: 1000, height: 800 },
      { id: "sx", projectId: "p1", name: "Old", pageNumber: 3, order: 2, imageId: "i3", width: 1000, height: 800, deleted: true },
    ]),
    markers: r("markers", [
      { id: "m1", projectId: "p1", sheetId: "s1", deviceTypeId: "cam-indoor", x: 0.1, y: 0.2, label: "CAM-1-01", room: "Kitchen", mount: "ceiling", wireType: "Cat6", closetId: "c1", tentative: false, notes: "Over the island", install: { status: "installed", by: "Mike Tran", at: ts } },
      { id: "m2", projectId: "p1", sheetId: "s1", deviceTypeId: "wap", x: 0.5, y: 0.5, label: "WAP-1-01", room: "Kitchen", mount: "ceiling", wireType: "Cat6", closetId: "c1", tentative: false, notes: "", install: { status: "issue", by: "Sam Diaz", at: ts, history: [{ status: "issue", at: ts, note: "No power at the box" }] } },
      { id: "m3", projectId: "p1", sheetId: "s1", deviceTypeId: "cam-indoor", x: 0.8, y: 0.8, label: "CAM-1-02", room: "Garage", mount: "wall", wireType: "Cat6", closetId: "c1", count: 3, tentative: true, notes: "" },
      { id: "m4", projectId: "p1", sheetId: "s2", deviceTypeId: "cam-indoor", x: 0.3, y: 0.3, label: "CAM-2-01", room: "Rec room", mount: "ceiling", wireType: "Cat6", closetId: "c1", tentative: false, notes: "", install: { status: "tested", at: ts } },
      { id: "m5", projectId: "p1", sheetId: "s1", deviceTypeId: "cam-indoor", x: 0.4, y: 0.4, label: "CAM-1-09", room: "Kitchen", mount: "ceiling", wireType: "Cat6", tentative: false, notes: "", deleted: true },
      { id: "m6", projectId: "p1", sheetId: "sx", deviceTypeId: "cam-indoor", x: 0.4, y: 0.4, label: "CAM-3-01", room: "Kitchen", mount: "ceiling", wireType: "Cat6", tentative: false, notes: "" },
    ]),
    runs: r("runs", [
      { id: "hr1", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.1, 0.2, 0.9, 0.9], typedFt: 40, wireType: "Cat6", markerId: "m1", closetId: "c1" },
      { id: "hr2", projectId: "p1", sheetId: "s1", kind: "wire", points: [0.5, 0.5, 0.9, 0.9], typedFt: 25, wireType: "Cat6", markerId: "m2", closetId: "c1" },
      { id: "led1", projectId: "p1", sheetId: "s1", kind: "led", deviceTypeId: "led-ceiling", points: [0, 0, 0.5, 0], typedFt: 18, zone: "1", switchLabel: "Kitchen cove" },
    ]),
    closets: r("closets", [{ id: "c1", projectId: "p1", sheetId: "s2", kind: "rack", x: 0.9, y: 0.9, name: "Basement rack" }]),
    estimate_lines: [],
    device_types: [],
    device_type_prices: [
      { owner_id: OWNER, device_type_id: "cam-indoor", unit_price: 150, labor_price: 50, billdu_product_id: null, updated_at: ts },
      { owner_id: OWNER, device_type_id: "wap", unit_price: 120, labor_price: 40, billdu_product_id: null, updated_at: ts },
    ],
    products: [
      { ...toRemote("products", { id: "prod-e7", deviceTypeId: "wap", brand: "eero", model: "7", sku: "E7", unitPrice: 0, laborPrice: 0, updatedAt: ts } as never), owner_id: OWNER },
      { ...toRemote("products", { id: "cab-1", deviceTypeId: "wire:Cat6", brand: "Belden", model: "Cat6 plenum", unitPrice: 0, laborPrice: 0, updatedAt: ts } as never), owner_id: OWNER },
    ],
    product_prices: [
      { owner_id: OWNER, product_id: "prod-e7", unit_price: 169, labor_price: 50, updated_at: ts },
      { owner_id: OWNER, product_id: "cab-1", unit_price: 0.4, labor_price: 0.1, updated_at: ts },
    ],
    project_finance: [],
    document_settings: [{ config: { depositPct: 25, paymentTermsDays: 30, payment: { bank: "ACCOUNT 000111222" } }, preferences: { pricing: { value: { markupPct: 10, taxPct: 8, laborMode: "separate", wirePrices: { Cat6: 0.5 }, includeTentative: false, currency: "USD" }, updatedAt: ts } } }],
    company_settings: [{ business_name: "Acme Low Voltage", phone: "555-0199", email: "office@acmelv.test", website: "acmelv.test", address: "5 Shop Rd", logo: "data:image/png;base64,LOGOBYTES", preferences: {} }],
    teams: [{ id: "t1", name: "Acme LV team", trades: ["lowvoltage", "electrical"] }],
    team_members: [
      { team_id: "t1", user_id: USER, role: "owner", name: "Olivia Owner", email: "owner@example.com", created_at: "2026-01-01T00:00:00Z" },
      { team_id: "t1", user_id: "u2", role: "tech", name: "Mike Tran", email: "mike@acmelv.test", created_at: "2026-01-02T00:00:00Z" },
      { team_id: "t1", user_id: "u3", role: "tech", name: "Mike Lee", email: "lee@acmelv.test", created_at: "2026-01-03T00:00:00Z" },
      { team_id: "t1", user_id: "u4", role: "admin", name: "Sam Diaz", email: "sam@acmelv.test", created_at: "2026-01-04T00:00:00Z" },
    ],
    photos: r("photos", [
      { id: "ph1", projectId: "p1", imageId: "img1", width: 4000, height: 3000, takenAt: "2026-12-02T15:00:00.000Z", takenBy: "Mike Tran", caption: "Island camera rough-in", tags: ["Pre-wire", "Camera"], markerId: "m1", sheetId: "s1", room: "Kitchen", lat: 40.1, lng: -74.2, annotations: [{ kind: "pen", color: "#f00", width: 0.01, points: [0, 0, 1, 1] }] },
      { id: "ph2", projectId: "p1", imageId: "img2", width: 1920, height: 1080, takenAt: "2026-12-03T15:00:00.000Z", takenBy: "Sam Diaz", caption: "Rack walkthrough", tags: ["Rack"], room: "Basement", kind: "video", videoId: "vid2", videoMime: "video/mp4", durationSec: 42, videoBytes: 5_000_000 },
      { id: "ph3", projectId: "p1", imageId: "img3", width: 100, height: 100, takenAt: "2026-12-04T15:00:00.000Z", caption: "HEIC shot", tags: [] },
      { id: "ph4", projectId: "p1", imageId: "img4", width: 100, height: 100, takenAt: "2026-12-05T15:00:00.000Z", caption: "Deleted one", deleted: true },
    ]),
    photo_comments: r("photoComments", [
      { id: "pc1", projectId: "p1", photoId: "ph1", author: "Sam Diaz", text: "Looks good" },
      { id: "pc2", projectId: "p1", photoId: "ph1", author: "Sam Diaz", text: "Gone", deleted: true },
    ]),
    checklists: r("checklists", [
      {
        id: "cl1",
        projectId: "p1",
        name: "Pre-wire walkthrough",
        items: [
          { id: "a", text: "Brackets at every device", requiresPhoto: true, done: true, doneBy: "Mike Tran", doneAt: ts },
          { id: "b", text: "Cables labeled", done: true },
          { id: "c", text: "Walkthrough with GC", assignee: "Sam Diaz", due: day(2) },
        ],
      },
      { id: "cl2", projectId: "p1", name: "Deleted list", items: [], deleted: true },
    ]),
    job_logs: r("jobLogs", [
      { id: "log1", projectId: "p1", date: day(-1), title: "Rough-in day 1", body: "Pulled Cat6 to the kitchen and garage.", author: "Mike Tran", report: { weather: { summary: "Clear", tempHighF: 60, tempLowF: 40 }, crew: [{ name: "Mike Tran", hours: 8 }, { name: "Sam Diaz", hours: 6 }], work: [{ text: "Kitchen cameras", sheetId: "s1" }], delays: [{ reason: "Waiting on GC", hours: 1 }], safety: { incident: false }, signature: { name: "Mike Tran", imageId: "sig1", signedAt: ts } } },
      { id: "log2", projectId: "p1", date: day(-3), body: "Old note", deleted: true },
    ]),
    tasks: r("tasks", [
      { id: "t1", projectId: "p1", number: 1, title: "Patch drywall at island", status: "open", priority: 1, assignee: "Mike Tran", due: day(-2), sheetId: "s1", x: 0.1, y: 0.2, markerId: "m1", room: "Kitchen", checklist: [{ id: "x", text: "Mud", done: true }, { id: "y", text: "Paint" }], photoIds: ["ph1"], activity: [{ id: "e1", at: ts, by: "Olivia Owner", kind: "created" }, { id: "e2", at: ts, by: "Sam Diaz", kind: "comment", text: "Use the blue tape" }], createdBy: "Olivia Owner" },
      { id: "t2", projectId: "p1", number: 2, title: "Label rack ports", status: "in_progress", assignee: "Sam Diaz", due: day(3), category: "Low voltage" },
      { id: "t3", projectId: "p1", number: 3, title: "Final clean", status: "done", due: day(-5) },
      { id: "t4", projectId: "p1", number: 7, title: "Deleted task", status: "open", deleted: true },
      { id: "t5", projectId: "p2", number: 1, title: "Patch ceiling at entry", status: "open", assignee: "Mike Tran" },
      { id: "t6", projectId: "p3", number: 1, title: "Patch on a deleted job", status: "open" },
    ]),
    rfis: r("rfis", [
      { id: "rfi1", projectId: "p1", number: 1, subject: "FACP location", question: "Where does the panel go?", suggestion: "Garage by the main panel", status: "open", ballInCourt: "them", due: day(-1), toName: "Gary GC", toCompany: "GC Inc", toEmail: "gary@gc.test", shareToken: SECRET, sender: { logo: "data:image/png;base64,LOGOBYTES" } },
      { id: "rfi2", projectId: "p2", number: 4, subject: "Ceiling height", question: "?", status: "answered", ballInCourt: "us", answer: "9 ft", answeredBy: "Gary" },
      { id: "rfi3", projectId: "p1", number: 2, subject: "Voided", question: "?", status: "void" },
    ]),
    change_orders: r("changeOrders", [
      { id: "co1", projectId: "p1", number: 1, title: "Two more cameras", reason: "client_request", status: "approved", lines: [{ id: "l1", kind: "custom", description: "Camera installed", qty: 2, unit: "each", unitPrice: 100 }], taxPct: 10, approvedName: "Jane", shareToken: SECRET, publicView: { v: 1, business: { logo: "data:image/png;base64,LOGOBYTES" } } },
      { id: "co2", projectId: "p1", number: 2, title: "Extra AP", reason: "field_condition", status: "sent", lines: [{ id: "l2", kind: "material", description: "AP", qty: 1, unit: "each", unitPrice: 100 }], markupPct: 20 },
    ]),
    sales_documents: r("salesDocs", [
      { id: "q1", projectId: "p1", kind: "quote", number: "Q-0001", status: "accepted", issueDate: day(-30), client: { name: "Jane Acme", company: "Acme Homes LLC", billingAddress: "PO Box 1" }, lines: [{ id: "a", description: "System", qty: 1, unitPrice: 2000, taxable: false }], taxes: [], total: 2000, subtotal: 2000, balanceDue: 2000, currency: "USD", respondedAt: day(-25), signature: SIGNATURE, signerName: "Jane", shareToken: SECRET, shareHash: "hash" },
      { id: "inv1", projectId: "p1", kind: "invoice", number: "INV-0007", status: "partially_paid", issueDate: day(-40), dueDate: day(-10), sentAt: day(-40), client: { name: "Jane Acme" }, lines: [{ id: "b", description: "Deposit", qty: 1, unitPrice: 1000, taxable: false }], taxes: [], total: 1000, subtotal: 1000, amountPaid: 300, balanceDue: 700, currency: "USD", invoiceType: "deposit" },
      { id: "cn1", projectId: "p1", kind: "credit_note", number: "CN-0001", status: "sent", issueDate: day(-5), convertedFrom: "inv1", client: { name: "Jane Acme" }, lines: [{ id: "c", description: "Credit", qty: 1, unitPrice: 100, taxable: false }], taxes: [], total: 100, subtotal: 100, currency: "USD" },
      { id: "inv2", projectId: "p1", kind: "invoice", status: "draft", client: { name: "Jane Acme" }, lines: [], taxes: [], total: 500, currency: "USD" },
      { id: "inv3", projectId: "p1", kind: "invoice", number: "INV-0009", status: "sent", issueDate: day(-1), dueDate: day(29), client: { name: "Jane Acme" }, lines: [], taxes: [], total: 50, balanceDue: 50, currency: "USD", deleted: true },
      { id: "inv4", projectId: "p3", kind: "invoice", number: "INV-0010", status: "sent", client: { name: "Gone" }, lines: [], taxes: [], total: 50, balanceDue: 50, currency: "USD" },
    ]),
    sales_document_payments: r("salesPayments", [
      { id: "pay1", projectId: "p1", documentId: "inv1", amount: 300, date: day(-20), method: "check", reference: "#1001" },
      { id: "pay2", projectId: "p1", documentId: "inv1", amount: 100, date: day(-19), method: "card", voided: true },
    ]),
    schedule_items: r("scheduleItems", [
      { id: "sc1", projectId: "p1", name: "Pre-wire", phase: "prewire", start: day(-3), end: day(2), crew: ["Mike Tran"], hoursPlanned: 40, progress: 50 },
      { id: "sc2", projectId: "p1", name: "Trim", phase: "trim", start: day(10), end: day(12), dependsOn: [{ id: "sc1" }] },
      { id: "sc3", projectId: "p2", name: "Rough-in", start: day(1), end: day(4) },
      { id: "sc4", projectId: "p1", name: "Way later", start: day(120), end: day(125) },
    ]),
    job_forms: r("forms", [
      {
        id: "f1",
        projectId: "p1",
        templateId: "tpl",
        name: "Cat6 test report",
        status: "submitted",
        submittedBy: "Mike Tran",
        submittedAt: ts,
        template: { id: "tpl", name: "Cat6 test report", category: "test", version: 1, fields: [{ id: "h", type: "heading", label: "Results" }, { id: "n", type: "number", label: "Runs tested", required: true }, { id: "ok", type: "yesno", label: "All passed" }, { id: "sig", type: "signature", label: "Tech" }] },
        values: { n: 12, ok: "yes" },
        signatures: [{ fieldId: "sig", name: "Mike Tran", imageId: "sig2", signedAt: ts }],
      },
    ]),
    job_documents: r("documents", [
      { id: "d1", projectId: "p1", name: "Permit.pdf", mime: "application/pdf", size: 204_800, fileId: "file1" },
      { id: "d2", projectId: "p1", name: "Old spec.pdf", mime: "application/pdf", size: 1000, fileId: "file2", deleted: true },
    ]),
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
  state = newState(tables());
  state.files.set("plans/p1/img1", JPEG);
  state.files.set("plans/p1/img2", JPEG);
  state.files.set("plans/p1/img3", new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]));
  token = await signToken(keys.pair.privateKey, claimsFor());
  env = { supabaseUrl: SB_URL, anonKey: ANON, site: SITE, fetchImpl: fakeSupabase(state, keys.jwk), limit: async () => ({ ok: true, retryAfter: 0 }), log: () => undefined };
});

const outputs: string[] = [];
async function call(name: string, args: Rec) {
  const req = new Request(`${SITE}/api/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await (await handleMcpPost(req, env)).json()) as { result: { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent?: Rec } };
  const res = body.result;
  outputs.push(JSON.stringify(res));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ...res, text: res.content[0].text ?? "", data: (res.structuredContent ?? {}) as any };
}
const tech = () => {
  state.role = "tech";
};
const restCalls = (part: string) => state.calls.filter((c) => c.url.includes(`/rest/v1/${part}`));

describe("search", () => {
  it("finds jobs by client, address and label, tasks, RFIs, documents and change orders, with links; deleted jobs are left out", async () => {
    const jobs = await call("search", { query: "acme" });
    expect(jobs.data.jobs.hits.map((h: Rec) => h.id)).toEqual(["p1"]);
    expect(jobs.data.jobs.hits[0].link).toBe(`${SITE}/project?id=p1&tab=overview`);
    expect(jobs.data.quotes.hits.map((h: Rec) => h.id)).toEqual(["q1"]); // client name "Jane Acme"
    expect((await call("search", { query: "pre-wire", types: ["jobs"] })).data.jobs.hits.map((h: Rec) => h.id)).toEqual(["p1"]);
    expect((await call("search", { query: "oak ave" })).data.jobs.hits.map((h: Rec) => h.id)).toEqual(["p2"]);

    const patch = await call("search", { query: "patch", types: ["tasks"] });
    expect(patch.data.tasks.hits.map((h: Rec) => h.id).sort()).toEqual(["t1", "t5"]); // not t6 (deleted job)
    expect(patch.data.tasks.hits.find((h: Rec) => h.id === "t1").link).toBe(`${SITE}/project?id=p1&tab=tasks&task=t1`);
    expect((await call("search", { query: "#2", types: ["tasks"] })).data.tasks.hits.map((h: Rec) => h.id)).toEqual(["t2"]);
    expect((await call("search", { query: "RFI-1", types: ["rfis"] })).data.rfis.hits.map((h: Rec) => h.id)).toEqual(["rfi1"]);
    expect((await call("search", { query: "INV-0007" })).data.invoices.hits.map((h: Rec) => h.id)).toEqual(["inv1"]);
    expect((await call("search", { query: "INV-0010" })).data.invoices.total).toBe(0); // on the deleted job
    expect((await call("search", { query: "co-2" })).data.change_orders.hits.map((h: Rec) => h.id)).toEqual(["co2"]);
    const none = await call("search", { query: "zzzz" });
    expect(none.data.note).toMatch(/Nothing matched/);
    expect((await call("search", { query: "**" })).isError).toBe(true);
  });

  it("technicians search jobs, tasks and RFIs only: money tables aren't even asked", async () => {
    tech();
    state.calls = [];
    const res = await call("search", { query: "acme" });
    expect(res.data.quotes).toBeUndefined();
    expect(res.data.jobs.total).toBe(1);
    expect(restCalls("sales_documents")).toHaveLength(0);
    expect(restCalls("change_orders")).toHaveLength(0);
    expect(res.data.note).toMatch(/aren't searched for technicians/);
  });
});

describe("get_job (details and health)", () => {
  it("client contact, products, closets, health with the next step; office extras", async () => {
    const res = await call("get_job", { job_id: "p1" });
    expect(res.isError).toBeFalsy();
    expect(res.data.job).toMatchObject({
      client: { name: "Acme Homes", email: "jane@acme.test", phone: "555-0100", company: "Acme Homes LLC", billing_address: "PO Box 1" },
      site_address: "1 Main St",
      status: "estimate",
      labels: ["Pre-wire"],
      notes: "Gate code 1234",
      link: `${SITE}/project?id=p1&tab=overview`,
    });
    expect(res.data.products).toEqual([{ type_id: "wap", type: "Wi-Fi access point", product_id: "prod-e7", product: "eero 7" }]);
    expect(res.data.closets).toEqual([{ id: "c1", name: "Basement rack", kind: "Network rack", floor: "Basement" }]);
    const h = res.data.health;
    expect(h).toMatchObject({ floors: 2, devices: 6, optional_devices: 3, led_runs: 1, tasks: { open: 2, overdue: 1 }, photos: { count: 3 }, daily_logs: { count: 1 } });
    expect(h.checklists).toMatchObject({ lists: 1, items: 3, items_done: 1, items_missing_photo: 1 }); // the bracket item has no photo
    expect(h.estimate.total).toBeGreaterThan(0);
    expect(h.next_step.text).toMatch(/overdue task/);
    expect(h.next_step.link).toMatch(new RegExp(`^${SITE}/project\\?id=p1&tab=tasks&tf=`));
    expect(res.data.floors.map((f: Rec) => f.name)).toEqual(["1st floor", "Basement"]);
  });

  it("technicians: no estimate, no billing details, no money tables read", async () => {
    tech();
    state.calls = [];
    const res = await call("get_job", { job_id: "p1" });
    expect(res.data.health.estimate).toBeUndefined();
    expect(res.data.job.client.company).toBeUndefined();
    expect(state.calls.some((c) => /sales_documents|_prices|project_finance|document_settings/.test(c.url))).toBe(false);
    expect((await call("get_job", { job_id: "p3" })).isError).toBe(true); // deleted job
  });
});

describe("plan details", () => {
  it("list_pins: every live device with details; room and type filters; paging", async () => {
    const all = await call("list_pins", { job_id: "p1" });
    expect(all.data.total).toBe(4); // not the deleted pin or the one on the deleted floor
    const m1 = all.data.pins.find((p: Rec) => p.id === "m1");
    expect(m1).toMatchObject({ floor: "1st floor", label: "CAM-1-01", code: "C", type: "Indoor camera", room: "Kitchen", count: 1, cables: ["Cat6"], closet: "Basement rack", install: { status: "installed", by: "Mike Tran" }, notes: "Over the island", photos: 1, photos_link: `${SITE}/project?id=p1&tab=photos&device=m1` });
    expect(all.data.pins.find((p: Rec) => p.id === "m2").product).toEqual({ id: "prod-e7", name: "eero 7", chosen_on: "job" });
    expect(all.data.pins.find((p: Rec) => p.id === "m3")).toMatchObject({ count: 3, tentative: true });

    const kitchen = await call("list_pins", { job_id: "p1", room: "kitchen" });
    expect(kitchen.data.pins.map((p: Rec) => p.id).sort()).toEqual(["m1", "m2"]);
    expect(kitchen.data.devices_by_type).toEqual(expect.arrayContaining([{ type_id: "cam-indoor", type: "Indoor camera", count: 1 }]));
    const cams = await call("list_pins", { job_id: "p1", type: "C" });
    expect(cams.data.devices_by_type).toEqual([{ type_id: "cam-indoor", type: "Indoor camera", count: 5 }]);
    expect((await call("list_pins", { job_id: "p1", floor: "basement" })).data.pins.map((p: Rec) => p.id)).toEqual(["m4"]);
    expect((await call("list_pins", { job_id: "p1", install_status: "issue" })).data.pins.map((p: Rec) => p.id)).toEqual(["m2"]);

    const p1 = await call("list_pins", { job_id: "p1", limit: 3 });
    expect(p1.data).toMatchObject({ total: 4, next_offset: 3 });
    const p2 = await call("list_pins", { job_id: "p1", limit: 3, offset: 3 });
    expect(p2.data.pins).toHaveLength(1);
    expect(p2.data.next_offset).toBeUndefined();
  });

  it("get_wiring: home runs per closet with cable feet, per floor, LED runs and the port schedule", async () => {
    const res = await call("get_wiring", { job_id: "p1", include_ports: true });
    const rack = res.data.closets.find((c: Rec) => c.id === "c1");
    expect(rack).toMatchObject({ name: "Basement rack", kind: "Network rack", floor: "Basement" });
    const cat6 = rack.cables.find((c: Rec) => c.type === "Cat6");
    expect(cat6.runs).toBe(6); // m1, m2, three for the count pin, m4
    expect(cat6.feet).toBe(65); // the two drawn home runs
    expect(res.data.cable_totals.cables).toEqual([{ type: "Cat6", home_runs: 2, feet: 65 }]);
    expect(res.data.led_runs).toEqual([expect.objectContaining({ id: "led1", feet: 18, zone: "1", switch: "Kitchen cove", floor: "1st floor" })]);
    expect(res.data.ports_total).toBe(6);
    expect(res.data.ports[0]).toMatchObject({ closet: "Basement rack", cable: "Cat6" });
    const basement = await call("get_wiring", { job_id: "p1", floor: "Basement" });
    expect(basement.data.closets[0].home_runs).toBe(1);
    expect(basement.data.led_runs).toEqual([]);
  });

  it("get_install_progress: by floor, category and closet, with issues", async () => {
    const res = await call("get_install_progress", { job_id: "p1" });
    // m1 installed, m2 issue, m4 tested; the tentative count pin isn't counted.
    expect(res.data.total).toMatchObject({ devices: 3, done: 1, pct: 33, by_status: { installed: 1, issue: 1, tested: 1 } });
    expect(res.data.by_floor.map((f: Rec) => f.name)).toEqual(["1st floor", "Basement"]);
    expect(res.data.issues).toEqual([expect.objectContaining({ kind: "device", id: "m2", label: "WAP-1-01", note: "No power at the box", floor: "1st floor" })]);
    expect(res.data.link).toBe(`${SITE}/project?id=p1&tab=field&section=progress`);
  });
});

describe("tasks", () => {
  it("list_tasks: open tasks by default, overdue flags, filters, every job without job_id (not deleted jobs)", async () => {
    const res = await call("list_tasks", { job_id: "p1" });
    expect(res.data.tasks.map((t: Rec) => t.id)).toEqual(["t1", "t2"]);
    expect(res.data.tasks[0]).toMatchObject({ number: 1, status: "open", priority: "high", assignee: "Mike Tran", overdue: true, floor: "1st floor", pin_id: "m1", checklist_open: 1, photos: 1, link: `${SITE}/project?id=p1&tab=tasks&task=t1` });
    expect((await call("list_tasks", { job_id: "p1", include_closed: true })).data.total).toBe(3);
    expect((await call("list_tasks", { job_id: "p1", due: "overdue" })).data.tasks.map((t: Rec) => t.id)).toEqual(["t1"]);
    expect((await call("list_tasks", { job_id: "p1", status: ["done"] })).data.tasks.map((t: Rec) => t.id)).toEqual(["t3"]);
    const mike = await call("list_tasks", { assignee: "mike tran" });
    expect(mike.data.tasks.map((t: Rec) => t.id).sort()).toEqual(["t1", "t5"]);
    expect(mike.data.tasks.find((t: Rec) => t.id === "t5").job).toEqual({ client: "Beta Builders", address: "9 Oak Ave" });
    const everyone = await call("list_tasks", {});
    expect(everyone.data.tasks.map((t: Rec) => t.id)).not.toContain("t6");
    expect(everyone.data.tasks.map((t: Rec) => t.id)).not.toContain("t4");
    const paged = await call("list_tasks", { limit: 1 });
    expect(paged.data).toMatchObject({ total: 3, next_offset: 1 });
    expect((await call("list_tasks", { floor: "1st floor" })).isError).toBe(true);
  });

  it("get_task: checklist, comments, history and photos; deleted tasks aren't found", async () => {
    const res = await call("get_task", { task_id: "t1" });
    expect(res.data.task).toMatchObject({ title: "Patch drywall at island", pin: { id: "m1", label: "CAM-1-01" }, comments: [{ by: "Sam Diaz", text: "Use the blue tape" }] });
    expect(res.data.task.checklist).toEqual([{ text: "Mud", done: true }, { text: "Paint", done: false }]);
    expect(res.data.task.photos).toEqual([{ id: "ph1", caption: "Island camera rough-in", taken_at: "2026-12-02T15:00:00.000Z", link: `${SITE}/project?id=p1&tab=photos&photo=ph1` }]);
    expect((await call("get_task", { task_id: "t4" })).isError).toBe(true);
    expect((await call("get_task", { task_id: "t6" })).isError).toBe(true); // deleted job
  });

  it("add_task: numbered after every task (deleted ones too), assigned to a team member, placed on a device; idempotent", async () => {
    const res = await call("add_task", { job_id: "p1", request_id: "r-1", title: " Replace cracked plate ", assignee: "sam", due: day(1), priority: "medium", pin_id: "m1", description: "Kitchen island" });
    expect(res.isError).toBeFalsy();
    expect(res.data.created).toBe(true);
    expect(res.data.task).toMatchObject({ number: 8, title: "Replace cracked plate", assignee: "Sam Diaz", priority: "medium", floor: "1st floor", room: "Kitchen", pin_id: "m1", status: "open" });
    const id = await stableId("northpin-mcp-task", USER, "p1", "r-1");
    const row = state.tables.tasks.find((t) => t.id === id)!;
    expect(row).toMatchObject({ project_id: "p1", number: 8, sheet_id: "s1", x: 0.1, y: 0.2, marker_id: "m1", created_by: "Olivia Owner", deleted: false });
    expect((row.activity as Rec[])[0]).toMatchObject({ kind: "created", by: "Olivia Owner" });
    const again = await call("add_task", { job_id: "p1", request_id: "r-1", title: "Replace cracked plate" });
    expect(again.data.created).toBe(false);
    expect(state.tables.tasks.filter((t) => t.id === id)).toHaveLength(1);

    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", assignee: "Mike" })).text).toMatch(/Mike Tran or Mike Lee/);
    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", assignee: "Bob" })).text).toMatch(/Nobody on the team is called "Bob".*Olivia Owner, Mike Tran, Mike Lee, Sam Diaz/);
    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", due: "2026-13-01" })).text).toMatch(/date like/);
    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", due: "next week" })).isError).toBe(true);
    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", x: 0.5 })).text).toMatch(/both x and y/);
    expect((await call("add_task", { job_id: "p1", request_id: "r-2", title: "x", pin_id: "m5" })).text).toMatch(/No pin/);
    const placed = await call("add_task", { job_id: "p1", request_id: "r-3", title: "Check box", floor: "Basement", x: 0.25, y: 0.75 });
    expect(placed.data.task).toMatchObject({ floor: "Basement", placed: "pin", number: 9 });

    // Technicians add tasks too (tasks carry no prices), as in the app.
    tech();
    expect((await call("add_task", { job_id: "p1", request_id: "r-4", title: "From the field" })).isError).toBeFalsy();
    state.lapsed = true;
    expect((await call("add_task", { job_id: "p1", request_id: "r-5", title: "x" })).text).toMatch(/read-only/);
    expect(resolveAssignee("anyone", null)).toBe("anyone");
  });
});

describe("photos", () => {
  it("list_photos: metadata only, filters, videos; deleted ones hidden", async () => {
    const res = await call("list_photos", { job_id: "p1" });
    expect(res.data.photos.map((p: Rec) => p.id)).toEqual(["ph3", "ph2", "ph1"]);
    const ph1 = res.data.photos.find((p: Rec) => p.id === "ph1");
    expect(ph1).toMatchObject({ kind: "photo", taken_by: "Mike Tran", caption: "Island camera rough-in", tags: ["Pre-wire", "Camera"], room: "Kitchen", floor: "1st floor", pin: { id: "m1", label: "CAM-1-01" }, gps: { lat: 40.1, lng: -74.2 }, comments: 1, link: `${SITE}/project?id=p1&tab=photos&photo=ph1` });
    expect(res.data.photos.find((p: Rec) => p.id === "ph2")).toMatchObject({ kind: "video", duration_sec: 42 });
    expect(JSON.stringify(res.data)).not.toMatch(/annotations/);
    expect((await call("list_photos", { job_id: "p1", tag: "camera" })).data.photos.map((p: Rec) => p.id)).toEqual(["ph1"]);
    expect((await call("list_photos", { job_id: "p1", kind: "video" })).data.photos.map((p: Rec) => p.id)).toEqual(["ph2"]);
    expect((await call("list_photos", { job_id: "p1", pin_id: "m1" })).data.photos.map((p: Rec) => p.id)).toEqual(["ph1"]);
    expect((await call("list_photos", { job_id: "p1", since: "2026-12-03", until: "2026-12-03" })).data.photos.map((p: Rec) => p.id)).toEqual(["ph2"]);
    expect((await call("list_photos", { job_id: "p1", limit: 2 })).data).toMatchObject({ total: 3, next_offset: 2 });
  });

  it("get_photo: the picture as an image block, a video's poster frame, never an unviewable or too-big file", async () => {
    const res = await call("get_photo", { photo_id: "ph1" });
    expect(res.content[1]).toEqual({ type: "image", data: Buffer.from(JPEG).toString("base64"), mimeType: "image/jpeg" });
    expect(res.data.photo.comments).toEqual([expect.objectContaining({ by: "Sam Diaz", text: "Looks good" })]);
    const img = state.calls.find((c) => c.url.includes("/storage/v1/object/authenticated/plans/p1/img1"))!;
    expect(img.auth).toBe(`Bearer ${token}`);
    const video = await call("get_photo", { photo_id: "ph2" });
    expect(video.content).toHaveLength(2);
    expect(video.data.note).toMatch(/poster frame.*clip itself isn't sent/);
    expect(state.calls.some((c) => c.url.includes("vid2"))).toBe(false);
    const heic = await call("get_photo", { photo_id: "ph3" });
    expect(heic.content).toHaveLength(1);
    expect(heic.data.image).toBe("unsupported");
    state.files.set("plans/p1/img1", new Uint8Array(3 * 1024 * 1024 + 1));
    expect((await call("get_photo", { photo_id: "ph1" })).data.image).toBe("too_big");
    expect((await call("get_photo", { photo_id: "ph4" })).isError).toBe(true);
  });
});

describe("checklists, logs, forms, RFIs, schedule, files", () => {
  it("checklists: progress and items", async () => {
    const list = await call("list_checklists", { job_id: "p1" });
    expect(list.data.checklists).toEqual([expect.objectContaining({ id: "cl1", items: 3, done: 1, pct: 33, items_missing_photo: 1 })]);
    const one = await call("get_checklist", { checklist_id: "cl1" });
    expect(one.data.checklist.items[0]).toMatchObject({ text: "Brackets at every device", done: true, complete: false, needs_photo: true, done_by: "Mike Tran" });
    expect(one.data.checklist.items[2]).toMatchObject({ assignee: "Sam Diaz", done: false });
    expect((await call("get_checklist", { checklist_id: "cl2" })).isError).toBe(true);
  });

  it("daily logs: list and detail with the report; add_job_note adds an entry and never changes a log", async () => {
    const list = await call("list_daily_logs", { job_id: "p1" });
    expect(list.data.logs).toEqual([expect.objectContaining({ id: "log1", title: "Rough-in day 1", signed: { by: "Mike Tran", at: ts }, crew: 2, man_hours: 14, delay_hours: 1, weather: expect.stringContaining("Clear") })]);
    const one = await call("get_daily_log", { log_id: "log1" });
    expect(one.data.log.report.work).toEqual([{ text: "Kitchen cameras", floor: "1st floor" }]);
    expect(one.data.log.text).toBe("Pulled Cat6 to the kitchen and garage.");

    const before = JSON.stringify(state.tables.job_logs.find((l) => l.id === "log1"));
    const note = await call("add_job_note", { job_id: "p1", request_id: "n-1", text: "Client asked for a camera at the side gate.", date: day(-1) });
    expect(note.data.created).toBe(true);
    expect(note.data.log).toMatchObject({ date: day(-1), author: "Olivia Owner", text: "Client asked for a camera at the side gate." });
    expect(JSON.stringify(state.tables.job_logs.find((l) => l.id === "log1"))).toBe(before);
    const again = await call("add_job_note", { job_id: "p1", request_id: "n-1", text: "Client asked for a camera at the side gate." });
    expect(again.data.created).toBe(false);
    expect(state.tables.job_logs).toHaveLength(3);
    const stored = state.tables.job_logs.find((l) => l.id === note.data.log.id)!;
    expect(stored).toMatchObject({ log_date: day(-1), report: null, deleted: false, project_id: "p1" });
    expect((await call("add_job_note", { job_id: "p1", request_id: "n-2", text: "x", date: "2026-13-45" })).isError).toBe(true);
    expect((await call("add_job_note", { job_id: "p3", request_id: "n-3", text: "x" })).isError).toBe(true);
  });

  it("forms: list and answers", async () => {
    const list = await call("list_forms", { job_id: "p1" });
    expect(list.data.forms[0]).toMatchObject({ id: "f1", status: "submitted", category: "test", submitted_by: "Mike Tran", link: `${SITE}/project?id=p1&tab=field&section=forms&form=f1` });
    const one = await call("get_form", { form_id: "f1" });
    expect(one.data.form.fields).toEqual([{ heading: "Results" }, { label: "Runs tested", type: "number", required: true, answer: 12 }, { label: "All passed", type: "yesno", answer: "yes" }, { label: "Tech", type: "signature", answer: expect.stringMatching(/^Signed by Mike Tran/) }]);
  });

  it("RFIs: per job and across jobs, overdue, details without the link secret", async () => {
    const all = await call("list_rfis", {});
    expect(all.data.rfis.map((x: Rec) => x.id).sort()).toEqual(["rfi1", "rfi2"]); // not the void one
    const one = all.data.rfis.find((x: Rec) => x.id === "rfi1");
    expect(one).toMatchObject({ number: "RFI-001", waiting_on: "them", overdue: true, to: "Gary GC, GC Inc", job: { client: "Acme Homes" } });
    expect((await call("list_rfis", { overdue: true })).data.rfis.map((x: Rec) => x.id)).toEqual(["rfi1"]);
    expect((await call("list_rfis", { status: "void", job_id: "p1" })).data.rfis.map((x: Rec) => x.id)).toEqual(["rfi3"]);
    const got = await call("get_rfi", { rfi_id: "rfi1" });
    expect(got.data.rfi).toMatchObject({ question: "Where does the panel go?", suggestion: "Garage by the main panel", to_email: "gary@gc.test" });
    const rfiReads = restCalls("rfis");
    for (const c of rfiReads) expect(c.url).not.toMatch(/share_token|sender/);
  });

  it("get_schedule: the look-ahead on one job or all, with status; the whole schedule on request", async () => {
    const job = await call("get_schedule", { job_id: "p1" });
    expect(job.data.items.map((i: Rec) => i.id)).toEqual(["sc1", "sc2"]);
    expect(job.data.items[0]).toMatchObject({ name: "Pre-wire", crew: ["Mike Tran"], hours_planned: 40, progress_pct: 50 });
    expect(job.data.items[1].after).toEqual(["Pre-wire"]);
    expect(job.data.items[1].status).toBe("upcoming");
    const all = await call("get_schedule", {});
    expect(all.data.items.map((i: Rec) => i.id).sort()).toEqual(["sc1", "sc2", "sc3"]);
    expect((await call("get_schedule", { job_id: "p1", all: true })).data.items.map((i: Rec) => i.id)).toContain("sc4");
  });

  it("list_files: metadata and a link, deleted ones hidden", async () => {
    const res = await call("list_files", { job_id: "p1" });
    expect(res.data.files).toEqual([{ id: "d1", name: "Permit.pdf", type: "application/pdf", size_kb: 200, added: ts }]);
    expect(res.data.link).toBe(`${SITE}/project?id=p1&tab=field&section=files`);
  });
});

describe("money (office only)", () => {
  it("technicians are refused every money tool, and the money tables aren't read", async () => {
    tech();
    state.calls = [];
    for (const [name, args] of [
      ["list_invoices", {}],
      ["get_invoice", { invoice_id: "inv1" }],
      ["list_documents", {}],
      ["get_job_billing", { job_id: "p1" }],
      ["list_change_orders", {}],
      ["get_change_order", { change_order_id: "co1" }],
      ["list_price_list", {}],
      ["set_job_status", { job_id: "p1", status: "approved" }],
    ] as const) {
      const res = await call(name, args);
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toMatch(/technician/);
    }
    expect(state.calls.some((c) => /sales_document|change_orders|_prices|document_settings/.test(c.url))).toBe(false);
  });

  it("list_invoices / get_invoice: statuses as the app shows them, balances, payments", async () => {
    const list = await call("list_invoices", {});
    expect(list.data.documents.map((d: Rec) => d.id).sort()).toEqual(["cn1", "inv1", "inv2"]); // not deleted, not on a deleted job
    const inv = list.data.documents.find((d: Rec) => d.id === "inv1");
    expect(inv).toMatchObject({ number: "INV-0007", status: "overdue", days_overdue: 10, total: 1000, paid: 300, balance: 700, invoice_type: "deposit", link: `${SITE}/project?id=p1&tab=money&step=invoices&doc=inv1` });
    expect(list.data.overdue_balance).toBe(700);
    expect((await call("list_invoices", { status: "overdue" })).data.documents.map((d: Rec) => d.id)).toEqual(["inv1"]);
    const one = await call("get_invoice", { invoice_id: "inv1" });
    expect(one.data.invoice).toMatchObject({ paid: 300, credited: 100, balance: 600, payments: [{ amount: 300, method: "check", reference: "#1001" }, { amount: 100, voided: true }] });
    expect(one.data.invoice.lines).toEqual([{ description: "Deposit", qty: 1, unit: "each", unit_price: 1000, total: 1000, taxable: false }]);
    expect((await call("get_invoice", { invoice_id: "q1" })).isError).toBe(true); // a quote isn't an invoice
    expect((await call("get_invoice", { invoice_id: "inv3" })).isError).toBe(true); // deleted
  });

  it("list_documents, get_job_billing, change orders", async () => {
    const docs = await call("list_documents", { job_id: "p1", kind: "quote" });
    expect(docs.data.documents).toEqual([expect.objectContaining({ id: "q1", status: "accepted", status_label: "Approved", client: "Jane Acme" })]);
    const b = await call("get_job_billing", { job_id: "p1" });
    expect(b.data).toMatchObject({ currency: "USD", approved_quote: { id: "q1", number: "Q-0001", total: 2000 }, approved_change_orders: 220, pending_change_orders: 120, contract: 2220, billed: 900, left_to_bill: 1320, unpaid: 700 });
    const cos = await call("list_change_orders", { job_id: "p1" });
    expect(cos.data).toMatchObject({ total: 2, approved_total: 220, pending_total: 120 });
    expect(cos.data.change_orders.find((c: Rec) => c.id === "co1")).toMatchObject({ number: "CO-001", reason: "Client request", status: "approved", total: 220, approved_by: "Jane" });
    const co2 = await call("get_change_order", { change_order_id: "co2" });
    expect(co2.data.change_order).toMatchObject({ markup_pct: 20, subtotal: 100, markup: 20, total: 120, lines: [{ description: "AP", qty: 1, unit_price: 120, total: 120, cost: 100 }] });
    for (const c of restCalls("change_orders")) expect(c.url).not.toMatch(/share_token|public_view/);
  });

  it("list_price_list: prices, products, cable and pricing settings", async () => {
    const res = await call("list_price_list", {});
    expect(res.data).toMatchObject({ currency: "USD", markup_pct: 10, tax_pct: 8, labor_mode: "separate" });
    expect(res.data.cable_prices_per_ft.Cat6).toBe(0.5);
    const wap = res.data.device_types.find((d: Rec) => d.id === "wap");
    expect(wap).toMatchObject({ unit_price: 120, labor_price: 40, products: [{ id: "prod-e7", name: "eero 7", sku: "E7", unit_price: 169, labor_price: 50 }] });
    expect(res.data.cable_products).toEqual([{ id: "cab-1", cable: "Cat6", name: "Belden Cat6 plenum", price_per_ft: 0.4, labor_per_ft: 0.1 }]);
    expect((await call("list_price_list", { search: "eero" })).data.device_types.map((d: Rec) => d.id)).toEqual(["wap"]);
  });
});

describe("company and job status", () => {
  it("get_company: details, trades, team; invoicing for the office only; no bank details or logo", async () => {
    const res = await call("get_company", {});
    expect(res.data.company).toEqual({ name: "Acme Low Voltage", phone: "555-0199", email: "office@acmelv.test", website: "acmelv.test", address: "5 Shop Rd" });
    expect(res.data.trades).toEqual(["lowvoltage", "electrical"]);
    expect(res.data.team.members[0]).toEqual({ name: "Olivia Owner", role: "owner", email: "owner@example.com", you: true });
    expect(res.data.invoicing).toMatchObject({ invoice: { payment_terms_days: 30 }, quote: { deposit_pct: 25 } });
    expect(JSON.stringify(res)).not.toMatch(/000111222|LOGOBYTES/);
    tech();
    const t = await call("get_company", {});
    expect(t.data.team.members[1]).toEqual({ name: "Mike Tran", role: "tech" });
    expect(t.data.invoicing).toBeUndefined();
    expect(t.data.your_role).toBe("tech");
  });

  it("set_job_status: office only, the app's edit stamp, nothing when it's already that", async () => {
    const res = await call("set_job_status", { job_id: "p1", status: "approved" });
    expect(res.data).toMatchObject({ changed: true, status: "approved", previous: "estimate" });
    const row = state.tables.projects.find((p) => p.id === "p1")!;
    expect(row.status).toBe("approved");
    expect(Date.parse(String(row.updated_at))).toBeGreaterThan(Date.parse(ts));
    const patch = state.calls.filter((c) => c.method === "PATCH" && c.url.includes("/rest/v1/projects"));
    expect(Object.keys(JSON.parse(patch[0].body!)).sort()).toEqual(["status", "updated_at"]);
    state.calls = [];
    expect((await call("set_job_status", { job_id: "p1", status: "approved" })).data.changed).toBe(false);
    expect(state.calls.some((c) => c.method === "PATCH")).toBe(false);
    expect((await call("set_job_status", { job_id: "p1", status: "done" })).isError).toBe(true);
    state.lapsed = true;
    expect((await call("set_job_status", { job_id: "p1", status: "installed" })).text).toMatch(/read-only/);
  });
});

describe("output", () => {
  it("no link secret, client signature or frozen client view ever leaves; answers are compact JSON", async () => {
    // Every answer the tests above produced (each test file runs in order).
    expect(outputs.length).toBeGreaterThan(50);
    for (const o of outputs) {
      expect(o).not.toContain(SECRET);
      expect(o).not.toContain("SIGNATUREBYTES");
      expect(o).not.toContain("LOGOBYTES");
    }
    const res = await call("list_files", { job_id: "p1" });
    expect(res.text).not.toMatch(/\n/);
    expect(res.text).not.toMatch(/null/);
    expect(compact({ a: null, b: [{ c: undefined, d: 1 }], e: { f: null } })).toEqual({ b: [{ d: 1 }], e: {} });
  });
});
