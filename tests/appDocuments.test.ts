// Quotes and invoices from the iPad / iPhone app (src/lib/server/appDocuments.ts), against the in-memory Supabase
// (tests/helpers/fakeSupabase.ts): the app's actions run the web's own code as the caller, so totals, numbers, links
// and invoices come out as on the web, and what the web refuses is refused here too.
import { beforeEach, describe, expect, it } from "vitest";
import { buildDocSnapshot, documentTotals, snapshotHash } from "@/lib/documents";
import {
  answerQuote,
  approveProposal,
  cleanPatch,
  createBlank,
  createQuote,
  deleteDraftAction,
  editProblem,
  remoteColumn,
  staleStamp,
  invoiceFromQuoteAction,
  recordPaymentAction,
  saveDocument,
  sendDocument,
  voidDocument,
} from "@/lib/server/appDocuments";
import type { McpContext } from "@/lib/server/mcp/context";
import { McpData, ToolError } from "@/lib/server/mcp/data";
import { toLocal, toRemote } from "@/lib/syncMap";
import type { Project, SalesDoc } from "@/lib/types";
import { ANON, fakeSupabase, newState, OWNER, SB_URL, SITE, USER, type FakeState } from "./helpers/fakeSupabase";

const ts = "2026-12-01T10:00:00.000Z";
const project: Project = { id: "p1", clientName: "Acme Homes", clientEmail: "pat@client.test", address: "1 Main St", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts };
const marker = (id: string, deviceTypeId: string, extra: Record<string, unknown> = {}) => ({ id, projectId: "p1", sheetId: "s1", deviceTypeId, x: 0.5, y: 0.5, label: id, room: "Kitchen", mount: "ceiling", wireType: "Cat6", notes: "", createdAt: ts, updatedAt: ts, ...extra });

function tables(): FakeState["tables"] {
  return {
    projects: [{ ...toRemote("projects", project as never), owner_id: OWNER }],
    sheets: [toRemote("sheets", { id: "s1", projectId: "p1", name: "Level 1", pageNumber: 1, order: 0, imageId: "i1", width: 100, height: 100, createdAt: ts, updatedAt: ts })],
    markers: [marker("m1", "cam-indoor"), marker("m2", "cam-indoor", { count: 4 })].map((m) => toRemote("markers", m)),
    runs: [],
    closets: [],
    estimate_lines: [],
    device_types: [],
    device_type_prices: [{ owner_id: OWNER, device_type_id: "cam-indoor", unit_price: 100, labor_price: 20, billdu_product_id: null, updated_at: ts }],
    products: [],
    product_prices: [],
    project_finance: [],
    document_settings: [{ config: {}, preferences: { pricing: { value: { markupPct: 0, taxPct: 8, laborMode: "combined", currency: "USD" }, updatedAt: ts } } }],
    company_settings: [{ business_name: "Acme LV", email: "office@acme.test", phone: "555-0100", address: "1 Main St", preferences: {} }],
    sales_documents: [],
    sales_document_payments: [],
    document_links: [],
  };
}

let state: FakeState;
let ctx: McpContext;
let clock = 0;
beforeEach(() => {
  clock = 0;
  state = newState(tables());
  ctx = {
    user: { id: USER, email: null, clientId: "app", sessionId: null, token: "t" },
    site: SITE,
    data: new McpData({ supabaseUrl: SB_URL, anonKey: ANON, token: "t", fetchImpl: fakeSupabase(state, {} as JsonWebKey) }),
    // Each call a second later, as saves are in real life (the stale check compares updated_at).
    now: () => new Date(Date.parse("2026-12-17T15:00:00.000Z") + 1000 * clock++),
  };
});

const stored = (id: string) => toLocal("salesDocs", state.tables.sales_documents.find((r) => r.id === id)!) as unknown as SalesDoc;
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ToolError);
  expect((e as Error).message).toMatch(re);
};

describe("app quotes", () => {
  it("makes a draft quote from the job's pricing once per request id", async () => {
    const a = await createQuote(ctx, { jobId: "p1", requestId: "r1" });
    expect(a.created).toBe(true);
    expect(a.document.kind).toBe("quote");
    expect(a.document.status).toBe("draft");
    expect(a.document.number ?? null).toBeNull();
    expect(a.document.total).toBe(documentTotals(a.document).total);
    expect(a.document.total).toBeGreaterThan(0);
    const again = await createQuote(ctx, { jobId: "p1", requestId: "r1" });
    expect(again.created).toBe(false);
    expect(again.document.id).toBe(a.document.id);
    expect(state.tables.sales_documents).toHaveLength(1);
  });

  it("saves edits with totals worked out on the server, and refuses a stale copy", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "b1", kind: "quote" });
    const lines = [
      { id: "s", kind: "section", description: "Cameras", qty: 0, unitPrice: 0, taxable: false },
      { id: "a", description: "Camera", qty: 3, unitPrice: 200, taxable: true },
      { id: "b", description: "Labor", qty: 1, unitPrice: 150, taxable: false },
    ];
    const { document: saved } = await saveDocument(ctx, { id: d.id, stamp: d.updatedAt, patch: { lines, taxes: [{ id: "t", name: "Tax", rate: 10 }], deposit: { type: "pct", value: 50 }, title: "Cameras" } });
    expect(saved.subtotal).toBe(750);
    expect(saved.taxTotal).toBe(60);
    expect(saved.total).toBe(810);
    expect(stored(d.id).title).toBe("Cameras");
    await fails(saveDocument(ctx, { id: d.id, stamp: d.updatedAt, patch: { title: "Old copy" } }), /changed this document/);
  });

  it("checks what the app sends", () => {
    expect(() => cleanPatch({ lines: [{ id: "a", description: "x", qty: "3", unitPrice: 1 }] })).toThrow(/quantity/);
    expect(() => cleanPatch({ lines: [{ id: "a", description: "x", qty: 1, unitPrice: 1 }, { id: "a", description: "y", qty: 1, unitPrice: 1 }] })).toThrow(/own id/);
    expect(() => cleanPatch({ deposit: { type: "pct", value: 150 } })).toThrow(/100%/);
    expect(() => cleanPatch({ dueDate: "next week" })).toThrow(/YYYY-MM-DD/);
    // Server-set fields are never taken from the app.
    expect(cleanPatch({ number: "Q-9", status: "paid", total: 1, title: "T" })).toEqual({ title: "T" });
  });

  it("send finalizes (the database numbers it) and publishes a link with the web's snapshot and hash", async () => {
    const { document: d } = await createQuote(ctx, { jobId: "p1", requestId: "r2" });
    const r = await sendDocument(ctx, { id: d.id, origin: SITE });
    expect(r.document.number).toBe("Q-0001");
    expect(r.document.status).toBe("sent");
    expect(r.document.sentAt).toBeTruthy();
    expect(r.url).toBe(`${SITE}/d?t=${r.document.shareToken}`);
    const link = state.tables.document_links.find((l) => l.id === r.document.shareToken)!;
    expect(link.document_id).toBe(d.id);
    const snap = link.snapshot as ReturnType<typeof buildDocSnapshot>;
    expect(snap.business.name).toBe("Acme LV");
    expect(snap.business.email).toBe("office@acme.test");
    expect(r.document.shareHash).toBe(snapshotHash(snap));
    // Sending again publishes a fresh link and withdraws the old one; the number stays.
    const again = await sendDocument(ctx, { id: d.id, origin: SITE });
    expect(again.document.number).toBe("Q-0001");
    expect(state.tables.document_links.find((l) => l.id === r.document.shareToken)!.status).toBe("revoked");
    // A sent document can't be edited or deleted any more; it can be voided.
    expect(editProblem(again.document)).toMatch(/client already has/);
    await fails(saveDocument(ctx, { id: d.id, patch: { title: "x" } }), /client already has/);
    await fails(deleteDraftAction(ctx, { id: d.id }), /Only drafts/);
    const v = await voidDocument(ctx, { id: d.id });
    expect(v.document.status).toBe("void");
    expect(state.tables.document_links.find((l) => l.id === again.document.shareToken)!.status).toBe("revoked");
  });

  it("marks a quote approved or declined like the web's Mark approved / Mark declined", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "a1", kind: "quote" });
    const sent = (await sendDocument(ctx, { id: d.id, origin: SITE })).document;
    const ok = await answerQuote(ctx, { id: sent.id, accepted: true });
    expect(ok.document.status).toBe("accepted");
    expect(ok.document.issueDate).toBe(sent.issueDate);
    expect(stored(sent.id).respondedAt ?? null).toBeNull();
    // Again is a no-op; an approved quote isn't marked declined.
    expect((await answerQuote(ctx, { id: sent.id, accepted: true })).document.status).toBe("accepted");
    await fails(answerQuote(ctx, { id: sent.id, accepted: false }), /already approved/);
    // A declined quote can still be approved later; invoices aren't quotes.
    const { document: q2 } = await createBlank(ctx, { jobId: "p1", requestId: "a2", kind: "quote" });
    expect((await answerQuote(ctx, { id: q2.id, accepted: false })).document.status).toBe("declined");
    expect((await answerQuote(ctx, { id: q2.id, accepted: true })).document.status).toBe("accepted");
    const { document: inv } = await createBlank(ctx, { jobId: "p1", requestId: "a3", kind: "invoice" });
    await fails(answerQuote(ctx, { id: inv.id, accepted: true }), /Only quotes/);
  });

  it("Mark approved with a note and payment method drafts the deposit invoice and approves the job, once", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "c1", kind: "quote" });
    await saveDocument(ctx, { id: d.id, patch: { lines: [{ id: "l1", kind: "item", description: "Camera", qty: 4, unitPrice: 250, taxable: false }], deposit: { type: "pct", value: 10 } } });
    const sent = (await sendDocument(ctx, { id: d.id, origin: SITE })).document;
    const ok = await answerQuote(ctx, { id: sent.id, accepted: true, note: " OK'd by text ", paymentMethod: "check" });
    expect(ok.document.status).toBe("accepted");
    expect(ok.document.options?.officeApproval).toMatchObject({ note: "OK'd by text", paymentMethod: "check" });
    expect(ok.document.options?.officeApproval?.at).toMatch(/^2026-12-17T15:00/);
    expect(ok.deposit?.id).toBe(`deposit-${sent.id}`);
    expect(stored(`deposit-${sent.id}`)).toMatchObject({ kind: "invoice", status: "draft", total: 100, convertedFrom: sent.id });
    expect(state.tables.projects[0].status).toBe("approved");
    expect((await answerQuote(ctx, { id: sent.id, accepted: true })).deposit).toBeNull();
    expect(state.tables.sales_documents.filter((r) => r.kind === "invoice")).toHaveLength(1);
    // A retry after the first call stopped before the deposit and the job: it finishes them, once.
    state.tables.sales_documents = state.tables.sales_documents.filter((r) => r.kind !== "invoice");
    state.tables.projects[0].status = "estimate";
    expect((await answerQuote(ctx, { id: sent.id, accepted: true })).deposit?.id).toBe(`deposit-${sent.id}`);
    expect(state.tables.projects[0].status).toBe("approved");
  });

  it("approves a client link for the client: the link's quote, its deposit, the job approved", async () => {
    state.tables.proposals = [
      {
        id: "tok-0000000000000000001",
        project_id: "p1",
        status: "viewed",
        snapshot: {
          title: "Quote — 1 Main St", createdAt: "2026-12-16T12:00:00.000Z", validUntil: null, currency: "USD", taxPct: 0, detail: "lines", depositPct: 20, terms: "",
          client: { name: "Acme Homes", email: "", phone: "", address: "1 Main St" },
          lines: [
            { key: "dev:cam-indoor", description: "Camera", qty: 5, unit: "ea", unitPrice: 120, total: 600, group: "devices" },
            { key: "opt:extra", description: "Extra", qty: 1, unit: "ea", unitPrice: 50, total: 50, group: "devices", optional: true, included: false },
          ],
        },
      },
    ];
    const r = await approveProposal(ctx, { proposalId: "tok-0000000000000000001", note: "In person", paymentMethod: "cash" });
    expect(r.document.id).toBe("quote-from-tok-0000000000000000001");
    expect(r.document).toMatchObject({ status: "accepted", total: 600 });
    expect(r.document.options?.approval?.proposalId).toBe("tok-0000000000000000001");
    expect(r.document.options?.officeApproval?.paymentMethod).toBe("cash");
    expect(r.deposit?.total).toBe(120);
    expect(state.tables.projects[0].status).toBe("approved");
    // Again: the same quote, nothing new.
    const again = await approveProposal(ctx, { proposalId: "tok-0000000000000000001" });
    expect(again.created).toBe(false);
    expect(state.tables.sales_documents).toHaveLength(2);
    state.tables.proposals[0].status = "declined";
    state.tables.proposals[0].id = "tok-0000000000000000002";
    await fails(approveProposal(ctx, { proposalId: "tok-0000000000000000002" }), /already answered/);
  });

  it("deletes drafts (soft)", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "b2", kind: "invoice" });
    await deleteDraftAction(ctx, { id: d.id });
    expect(state.tables.sales_documents.find((r) => r.id === d.id)!.deleted).toBe(true);
  });
});

describe("app invoices", () => {
  async function sentQuote() {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "q", kind: "quote" });
    await saveDocument(ctx, { id: d.id, patch: { lines: [{ id: "a", description: "Work", qty: 1, unitPrice: 1000, taxable: false }], taxes: [], deposit: { type: "pct", value: 30 } } });
    return (await sendDocument(ctx, { id: d.id, origin: SITE })).document;
  }

  it("deposit, then the remaining balance, like the web's Convert dialog", async () => {
    const q = await sentQuote();
    const dep = await invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "i1", how: { mode: "deposit", pct: 30 } });
    expect(dep.document.kind).toBe("invoice");
    expect(dep.document.invoiceType).toBe("deposit");
    expect(dep.document.total).toBe(300);
    expect(dep.document.convertedFrom).toBe(q.id);
    expect((await invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "i1", how: { mode: "deposit", pct: 30 } })).created).toBe(false);
    const fin = await invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "i2", how: { mode: "final" } });
    expect(fin.document.invoiceType).toBe("final");
    expect(fin.document.total).toBe(700);
  });

  it("refuses invoices from drafts and bad amounts", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "q2", kind: "quote" });
    await fails(invoiceFromQuoteAction(ctx, { quoteId: d.id, requestId: "x", how: { mode: "full" } }), /Finalize the quote/);
    const q = await sentQuote();
    await fails(invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "y", how: { mode: "deposit", pct: 0 } }), /between 0 and 100/);
    await fails(invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "z", how: { mode: "final" } }), /nothing billed/);
  });

  it("records payments once per request id; the database works out the balance", async () => {
    const q = await sentQuote();
    const { document: inv } = await invoiceFromQuoteAction(ctx, { quoteId: q.id, requestId: "i3", how: { mode: "full" } });
    await fails(recordPaymentAction(ctx, { invoiceId: inv.id, requestId: "p", amount: 100, date: "2026-12-17", method: "zelle" }), /Finalize the invoice/);
    await sendDocument(ctx, { id: inv.id, origin: SITE });
    const p1 = await recordPaymentAction(ctx, { invoiceId: inv.id, requestId: "p", amount: 400, date: "2026-12-17", method: "zelle", reference: "conf 123" });
    expect(p1.document.amountPaid).toBe(400);
    expect(p1.document.balanceDue).toBe(600);
    expect(p1.document.status).toBe("partially_paid");
    await recordPaymentAction(ctx, { invoiceId: inv.id, requestId: "p", amount: 400, date: "2026-12-17", method: "zelle" });
    expect(state.tables.sales_document_payments).toHaveLength(1);
    await fails(recordPaymentAction(ctx, { invoiceId: inv.id, requestId: "p2", amount: 10, date: "2026-12-17", method: "bitcoin" }), /method/);
    await fails(voidDocument(ctx, { id: inv.id }), /has payments/);
    const p2 = await recordPaymentAction(ctx, { invoiceId: inv.id, requestId: "p3", amount: 600, date: "2026-12-18", method: "check" });
    expect(p2.document.status).toBe("paid");
  });

  it("technicians can't use any of it", async () => {
    state.role = "tech";
    await fails(createQuote(ctx, { jobId: "p1", requestId: "r" }), /office/);
  });
});

describe("writes", () => {
  it("compare stamps as times: the apps keep milliseconds, the database microseconds", () => {
    expect(staleStamp("2026-12-17T15:00:00.123Z", "2026-12-17T15:00:00.123456+00:00")).toBe(false);
    expect(staleStamp("2026-12-17T15:00:00.122Z", "2026-12-17T15:00:00.123456+00:00")).toBe(true);
    expect(staleStamp(null, "2026-12-17T15:00:00+00:00")).toBe(false);
    expect(remoteColumn("shareToken")).toBe("share_token");
    expect(remoteColumn("voidedAt")).toBe("voided_at");
  });

  it("send, void and delete write only their own columns (a client's answer in between survives)", async () => {
    const { document: d } = await createBlank(ctx, { jobId: "p1", requestId: "w1", kind: "quote" });
    await sendDocument(ctx, { id: d.id, origin: SITE });
    // The client approves before the office voids it from the app.
    Object.assign(state.tables.sales_documents.find((r) => r.id === d.id)!, { signer_name: "Pat" });
    await voidDocument(ctx, { id: d.id });
    const patches = state.calls.filter((c) => c.method === "PATCH" && c.url.includes("/sales_documents")).map((c) => Object.keys(JSON.parse(c.body!)).sort());
    expect(patches).toEqual([
      ["issue_date", "status", "updated_at"],
      ["sent_at", "share_hash", "share_token", "updated_at"],
      ["status", "updated_at", "voided_at"],
    ]);
    expect(state.tables.sales_documents.find((r) => r.id === d.id)!.signer_name).toBe("Pat");
  });
});
