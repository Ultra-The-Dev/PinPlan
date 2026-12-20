// The server's follow-up to a client's answer (src/lib/server/approvals.ts), against a small in-memory stand-in for
// the database's REST API: the approved quote, the deposit draft, the job approved, the office notified, once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const calls: string[] = [];
const pushes: { users: string[]; key: string }[] = [];
let lapsed = false;

function matches(row: Row, query: URLSearchParams): boolean {
  for (const [k, v] of query) {
    if (["select", "order", "limit", "on_conflict", "offset"].includes(k)) continue;
    const [op, ...rest] = v.split(".");
    const val = rest.join(".");
    const have = row[k];
    if (op === "eq" && String(have) !== val) return false;
    if (op === "is" && val === "null" && have != null) return false;
    if (op === "gte" && !(String(have ?? "") >= val)) return false;
    if (op === "in") {
      const list = val.replace(/^\(|\)$/g, "").split(",").map((s) => s.replace(/^"|"$/g, ""));
      if (!list.includes(String(have))) return false;
    }
  }
  return true;
}

async function fakeService(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(`https://sb.test${path}`);
  const method = init.method ?? "GET";
  calls.push(`${method} ${url.pathname}`);
  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    const name = url.pathname.slice("/rest/v1/rpc/".length);
    const body = JSON.parse(String(init.body ?? "{}"));
    if (name === "billing_owner") return Response.json((db.projects ?? []).find((p) => p.id === body.pid)?.owner_id ?? null);
    if (name === "team_can_write") return typeof body.owner === "string" ? Response.json(!lapsed) : new Response("bad args", { status: 400 });
    if (name === "office_recipients") return Response.json([body.p_owner, "admin-user"]);
    return new Response("no", { status: 404 });
  }
  const table = url.pathname.slice("/rest/v1/".length);
  const rows = (db[table] ??= []);
  if (method === "GET") return Response.json(rows.filter((r) => matches(r, url.searchParams)));
  if (method === "PATCH") {
    const body = JSON.parse(String(init.body));
    const hit = rows.filter((r) => matches(r, url.searchParams));
    for (const r of hit) Object.assign(r, body);
    return Response.json(hit);
  }
  if (method === "POST") {
    const keys = (url.searchParams.get("on_conflict") ?? "id").split(",");
    const out: Row[] = [];
    for (const r of JSON.parse(String(init.body)) as Row[]) {
      if (rows.some((x) => keys.every((k) => x[k] === r[k]))) continue;
      const row = { ...r };
      // The database numbers a document that isn't a draft.
      if (table === "sales_documents" && row.status !== "draft") row.number = `Q-${rows.length + 1}`;
      rows.push(row);
      out.push(row);
    }
    return Response.json(out, { status: 201 });
  }
  return new Response(null, { status: 405 });
}

vi.mock("@/lib/server/supabaseAdmin", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/supabaseAdmin")>()),
  serviceConfigured: () => true,
  serviceFetch: (p: string, i?: RequestInit) => fakeService(p, i),
}));
vi.mock("@/lib/server/apns", () => ({
  pushToUsers: async (users: string[], a: { bodyKey: string }) => {
    pushes.push({ users, key: a.bodyKey });
    return users.length;
  },
}));

const RESPONDED = "2026-12-18T15:00:00.000Z";
const snapshot = {
  version: 1,
  title: "Security system",
  message: "",
  createdAt: "2026-12-17T12:00:00.000Z",
  validUntil: null,
  currency: "USD",
  taxPct: 0,
  detail: "lines",
  depositPct: 10,
  terms: "",
  business: { name: "Test Co", address: "", phone: "", email: "", website: "", tagline: "", logo: "", brandColor: "", accentColor: "", serviceArea: "" },
  client: { name: "Test Client", email: "", phone: "", address: "1 Test St" },
  scope: [],
  floors: [],
  lines: [
    { key: "dev:cam", description: "Camera", qty: 4, unit: "ea", unitPrice: 250, total: 1000, group: "devices" },
    { key: "opt:door", description: "Doorbell", qty: 1, unit: "ea", unitPrice: 300, total: 300, group: "devices", optional: true },
  ],
};

function seed() {
  for (const k of Object.keys(db)) delete db[k];
  calls.length = 0;
  pushes.length = 0;
  lapsed = false;
  db.projects = [
    { id: "job1", owner_id: "owner-user", client_name: "Test Client", address: "1 Test St", status: "estimate", deleted: false, updated_at: "2026-12-17T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z" },
  ];
  db.proposals = [
    {
      id: "prop-token-0000000000001",
      owner_id: "owner-user",
      project_id: "job1",
      snapshot,
      status: "accepted",
      client_name: "Test Client",
      signature: "data:image/png;base64,AAAA",
      chosen_options: ["opt:door"],
      accepted_total: 1300,
      client_note: null,
      responded_at: RESPONDED,
      payment_method: "zelle",
      approval_processed_at: null,
    },
  ];
  db.sales_documents = [];
  db.estimate_lines = [];
  db.notifications = [];
}

describe("server follow-up to a client's answer", () => {
  beforeEach(seed);
  afterEach(() => vi.resetModules());

  it("turns an approved proposal into the approved quote, a deposit draft, an approved job and notifications", async () => {
    const { processProposal } = await import("@/lib/server/approvals");
    const r = await processProposal("prop-token-0000000000001");
    expect(r.status).toBe("done");
    const quote = db.sales_documents.find((d) => d.id === "quote-from-prop-token-0000000000001")!;
    expect(quote.status).toBe("accepted");
    expect(quote.kind).toBe("quote");
    expect(quote.signature).toBe("data:image/png;base64,AAAA");
    expect(quote.payment_method).toBe("zelle");
    expect(quote.approval_processed_at).toBeTruthy();
    expect(quote.total).toBe(1300);
    const inv = db.sales_documents.find((d) => d.kind === "invoice")!;
    expect(inv.id).toBe("deposit-quote-from-prop-token-0000000000001");
    expect(inv.status).toBe("draft");
    expect(inv.total).toBe(130);
    expect(db.projects[0].status).toBe("approved");
    expect(db.estimate_lines).toEqual([expect.objectContaining({ key: "opt:door", include: true, project_id: "job1" })]);
    expect(db.notifications.map((n) => n.user_id).sort()).toEqual(["admin-user", "owner-user"]);
    expect(db.notifications[0]).toMatchObject({ kind: "client_approved", ref: "p:prop-token-0000000000001", project_id: "job1" });
    expect((db.notifications[0].params as Row).number).toBe(quote.number);
    expect(pushes).toEqual([{ users: ["owner-user", "admin-user"], key: "%1$@ approved %2$@. The job is approved and the deposit invoice is drafted." }]);
    expect(db.proposals[0].approval_processed_at).toBeTruthy();
  });

  it("a link the office already marked approved gets the client's signature, with no second quote or deposit", async () => {
    const approval = { source: "proposal", proposalId: "prop-token-0000000000001", signerName: null, respondedAt: null, signature: null, chosenOptions: [], clientNote: null, total: null };
    db.sales_documents = [
      {
        id: "quote-from-prop-token-0000000000001", project_id: "job1", owner_id: "owner-user", kind: "quote", status: "accepted", deleted: false, number: "Q-7",
        lines: [], signature: null, responded_at: null, updated_at: "2026-12-18T10:00:00.000Z", created_at: "2026-12-18T10:00:00.000Z",
        options: { approval, officeApproval: { at: "2026-12-18T10:00:00.000Z", note: "OK'd by text", paymentMethod: "check" } },
      },
      { id: "deposit-quote-from-prop-token-0000000000001", project_id: "job1", owner_id: "owner-user", kind: "invoice", status: "draft", deleted: false, converted_from: "quote-from-prop-token-0000000000001", lines: [] },
    ];
    db.projects[0].status = "approved";
    const { processProposal } = await import("@/lib/server/approvals");
    expect((await processProposal("prop-token-0000000000001")).status).toBe("done");
    expect(db.sales_documents).toHaveLength(2);
    const quote = db.sales_documents[0];
    expect(quote).toMatchObject({ signature: "data:image/png;base64,AAAA", signer_name: "Test Client", responded_at: RESPONDED, payment_method: "zelle" });
    const opts = quote.options as { approval: Row; officeApproval: Row };
    expect(opts.officeApproval.note).toBe("OK'd by text");
    expect(opts.approval).toMatchObject({ signerName: "Test Client", respondedAt: RESPONDED, chosenOptions: ["opt:door"], paymentMethod: "zelle" });
    // The backstop doesn't take the signed quote for a second answer (no second bell or banner).
    const { processPending } = await import("@/lib/server/approvals");
    const sent = pushes.length;
    const pending = await processPending();
    expect([...pending.proposals, ...pending.quotes]).toEqual([]);
    expect(pushes).toHaveLength(sent);
  });

  it("runs once: a second call (reload, the backstop) changes nothing and sends nothing", async () => {
    const { processProposal, processPending } = await import("@/lib/server/approvals");
    await processProposal("prop-token-0000000000001");
    const before = JSON.stringify(db);
    pushes.length = 0;
    expect((await processProposal("prop-token-0000000000001")).status).toBe("skipped");
    const pending = await processPending();
    expect([...pending.proposals, ...pending.quotes]).toEqual([]);
    expect(JSON.stringify(db)).toBe(before);
    expect(pushes).toEqual([]);
  });

  it("a run that stopped halfway is finished without a second quote, invoice or banner", async () => {
    const { processProposal } = await import("@/lib/server/approvals");
    await processProposal("prop-token-0000000000001");
    db.proposals[0].approval_processed_at = null; // as if it died before the last step
    db.sales_documents.find((d) => d.kind === "invoice")!.title = "Edited by the office";
    pushes.length = 0;
    expect((await processProposal("prop-token-0000000000001")).status).toBe("done");
    expect(db.sales_documents.filter((d) => d.kind === "quote")).toHaveLength(1);
    expect(db.sales_documents.filter((d) => d.kind === "invoice")).toHaveLength(1);
    expect(db.sales_documents.find((d) => d.kind === "invoice")!.title).toBe("Edited by the office");
    expect(db.notifications).toHaveLength(2);
    expect(pushes).toEqual([{ users: [], key: expect.any(String) }]);
  });

  it("never brings back a deposit draft the office deleted", async () => {
    const { processProposal } = await import("@/lib/server/approvals");
    await processProposal("prop-token-0000000000001");
    db.sales_documents = db.sales_documents.filter((d) => d.kind !== "invoice");
    db.sales_documents.push({ id: "deposit-quote-from-prop-token-0000000000001", project_id: "job1", kind: "invoice", status: "draft", deleted: true });
    db.proposals[0].approval_processed_at = null;
    await processProposal("prop-token-0000000000001");
    expect(db.sales_documents.filter((d) => d.kind === "invoice")).toHaveLength(1);
    expect(db.sales_documents.find((d) => d.kind === "invoice")!.deleted).toBe(true);
  });

  it("a decline only tells the office", async () => {
    db.proposals[0].status = "declined";
    const { processProposal } = await import("@/lib/server/approvals");
    expect((await processProposal("prop-token-0000000000001")).status).toBe("done");
    expect(db.sales_documents).toEqual([]);
    expect(db.projects[0].status).toBe("estimate");
    expect(db.notifications.map((n) => n.kind)).toEqual(["client_declined", "client_declined"]);
  });

  it("answers from before the feature and plan reviews are only marked done", async () => {
    db.proposals[0].responded_at = "2026-12-01T00:00:00.000Z";
    const { processProposal } = await import("@/lib/server/approvals");
    expect((await processProposal("prop-token-0000000000001")).status).toBe("skipped");
    expect(db.sales_documents).toEqual([]);
    expect(db.notifications).toEqual([]);
    expect(db.proposals[0].approval_processed_at).toBeTruthy();
  });

  it("a quote approved on its own link (/d) gets the deposit draft and the job is approved", async () => {
    db.proposals = [];
    db.sales_documents.push({
      id: "q1",
      project_id: "job1",
      kind: "quote",
      status: "accepted",
      number: "Q-0007",
      title: "Cameras",
      client: { name: "Test Client" },
      lines: [{ id: "l1", kind: "item", description: "Camera", qty: 2, unitPrice: 500, taxable: true }],
      taxes: [],
      deposit: { type: "pct", value: 10 },
      currency: "USD",
      subtotal: 1000,
      total: 1000,
      responded_at: RESPONDED,
      signer_name: "Test Client",
      payment_method: "check",
      deleted: false,
      issue_date: "2026-12-17",
      created_at: "2026-12-17T00:00:00.000Z",
      updated_at: "2026-12-18T15:00:00.000Z",
      approval_processed_at: null,
    });
    const { processPending } = await import("@/lib/server/approvals");
    const r = await processPending();
    expect(r.quotes).toEqual([expect.objectContaining({ status: "done", quoteId: "q1", invoiceId: "deposit-q1" })]);
    const inv = db.sales_documents.find((d) => d.id === "deposit-q1")!;
    expect(inv).toMatchObject({ kind: "invoice", status: "draft", total: 100 });
    expect(db.projects[0].status).toBe("approved");
    expect(db.notifications.map((n) => n.ref)).toEqual(["d:q1", "d:q1"]);
    expect(db.sales_documents.find((d) => d.id === "q1")!.approval_processed_at).toBeTruthy();
  });
  it("without a deposit the banner doesn't promise an invoice", async () => {
    db.proposals[0].snapshot = { ...snapshot, depositPct: null };
    const { processProposal } = await import("@/lib/server/approvals");
    await processProposal("prop-token-0000000000001");
    expect(db.sales_documents.filter((d) => d.kind === "invoice")).toEqual([]);
    expect(pushes[0].key).toBe("%1$@ approved %2$@.");
  });

  it("a company whose subscription lapsed is told, but nothing is written to its job", async () => {
    lapsed = true;
    const { processProposal } = await import("@/lib/server/approvals");
    expect((await processProposal("prop-token-0000000000001")).status).toBe("done");
    expect(db.sales_documents).toEqual([]);
    expect(db.projects[0].status).toBe("estimate");
    expect(db.notifications).toHaveLength(2);
  });
});
