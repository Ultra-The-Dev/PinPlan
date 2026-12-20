// Quotes and invoices for the iPad / iPhone app (server-only; docs/documents.md "iPad / iPhone"). The native app
// never writes sales_documents itself: it asks here, and this runs the web's own code (documents.ts,
// docFromEstimate.ts) as the signed-in person (their token, RLS), so numbering, money, snapshots and link hashes
// are the same on every device. The app pulls the result with its next sync; each answer also carries the document.
import { autoDepositFor } from "@/lib/autoDeposit";
import { quoteFromEstimate, type QuoteBuildOptions } from "@/lib/docFromEstimate";
import {
  buildDocSnapshot,
  documentUrl,
  invoicesFromQuote,
  invoiceFromQuote,
  newDocument,
  proposalQuoteId,
  snapshotHash,
  today,
  wasSent,
  withTotals,
  type InvoiceMode,
} from "@/lib/documents";
import { toLocal, toRemote } from "@/lib/syncMap";
import type { BusinessSettings, DocClient, DocLine, DocPayment, PaymentMethod, SalesDoc } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, stableId, type McpContext } from "./mcp/context";
import { markQuoteApproved, quoteFromOfficeApproval } from "@/lib/officeApproval";
import { newToken, type ProposalSnapshot } from "@/lib/proposal";
import { ToolError, type McpData } from "./mcp/data";
import { pricedJob } from "./mcp/quotes";

type Rec = Record<string, unknown>;
const enc = encodeURIComponent;

/** What the app may change on a document it can still edit (never number, status, money totals or answers). */
export const EDITABLE_FIELDS = [
  "title",
  "client",
  "lines",
  "discount",
  "taxes",
  "fees",
  "deposit",
  "notes",
  "terms",
  "footer",
  "internalNotes",
  "issueDate",
  "dueDate",
  "validUntil",
  "termsDays",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

export const PAYMENT_METHOD_IDS: PaymentMethod[] = ["cash", "check", "card", "ach", "zelle", "other"];

/** Why a document can't be edited from the app, or null. Like the web: drafts, and finalized ones not sent yet. */
export function editProblem(d: SalesDoc): string | null {
  if (d.deleted) return "This document was deleted.";
  if (d.status === "void") return "This document is void.";
  if (d.status === "draft") return null;
  if (wasSent(d)) return "The client already has this document, so it can't be changed. Void it and make a new one, or use a change order.";
  if (d.kind === "invoice" && d.amountPaid > 0) return "This invoice has payments, so it can't be changed.";
  return null;
}

const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : v === null ? null : undefined);

/** The app's edit, checked field by field; anything malformed is refused rather than half-saved. */
export function cleanPatch(raw: unknown): Partial<Pick<SalesDoc, EditableField>> {
  if (!raw || typeof raw !== "object") throw new ToolError("Nothing to save.", "invalid");
  const p = raw as Rec;
  const out: Rec = {};
  for (const k of EDITABLE_FIELDS) {
    if (!(k in p)) continue;
    const v = p[k];
    switch (k) {
      case "title":
      case "notes":
      case "terms":
      case "footer":
      case "internalNotes": {
        const t = text(v, k === "title" ? 200 : 20_000);
        if (t === undefined) throw new ToolError(`${k} must be text.`, "invalid");
        out[k] = t;
        break;
      }
      case "issueDate":
      case "dueDate":
      case "validUntil":
        if (v !== null && !isDay(v)) throw new ToolError(`${k} must be a date (YYYY-MM-DD).`, "invalid");
        out[k] = v;
        break;
      case "termsDays":
        if (v !== null && (num(v) === null || (v as number) < 0 || (v as number) > 365)) throw new ToolError("termsDays must be 0–365 days.", "invalid");
        out[k] = v === null ? null : Math.round(v as number);
        break;
      case "client": {
        if (!v || typeof v !== "object") throw new ToolError("client must be an object.", "invalid");
        const c = v as Rec;
        const s = (x: unknown) => (typeof x === "string" ? x.slice(0, 500) : undefined);
        const client: DocClient = { name: s(c.name) ?? "" };
        for (const f of ["company", "email", "phone", "billingAddress", "siteAddress"] as const) if (s(c[f]) !== undefined) client[f] = s(c[f]);
        out.client = client;
        break;
      }
      case "lines":
        out.lines = cleanLines(v);
        break;
      case "taxes": {
        if (!Array.isArray(v) || v.length > 10) throw new ToolError("taxes must be a list (at most 10).", "invalid");
        out.taxes = v.map((t) => {
          const r = t as Rec;
          if (typeof r?.id !== "string" || num(r.rate) === null || (r.rate as number) < 0 || (r.rate as number) > 100) throw new ToolError("Each tax needs an id and a rate from 0 to 100.", "invalid");
          return { id: r.id, name: typeof r.name === "string" ? r.name.slice(0, 100) : "Tax", rate: r.rate as number, ...(typeof r.changeOrderId === "string" ? { changeOrderId: r.changeOrderId } : {}) };
        });
        break;
      }
      case "discount":
      case "deposit":
        out[k] = v === null ? null : cleanAdjust(v, k);
        break;
      case "fees": {
        if (v === null) {
          out.fees = null;
          break;
        }
        if (!Array.isArray(v) || v.length > 20) throw new ToolError("fees must be a list (at most 20).", "invalid");
        out.fees = v.map((f) => {
          const r = f as Rec;
          if (typeof r?.id !== "string" || num(r.amount) === null) throw new ToolError("Each fee needs an id and an amount.", "invalid");
          return { id: r.id, label: typeof r.label === "string" ? r.label.slice(0, 200) : "", amount: r.amount as number, ...(r.taxable === true ? { taxable: true } : {}) };
        });
        break;
      }
    }
  }
  return out as Partial<Pick<SalesDoc, EditableField>>;
}

function cleanAdjust(v: unknown, what: string) {
  const r = v as Rec;
  if (!r || (r.type !== "pct" && r.type !== "fixed") || num(r.value) === null || (r.value as number) < 0) throw new ToolError(`${what} must be {type: "pct" | "fixed", value ≥ 0}.`, "invalid");
  if (r.type === "pct" && (r.value as number) > 100) throw new ToolError(`${what} can't be more than 100%.`, "invalid");
  return { type: r.type as "pct" | "fixed", value: r.value as number };
}

/** Lines keep every field the web knows (key, sku, unit, taxIds, optional…); only the shape is checked. */
function cleanLines(v: unknown): DocLine[] {
  if (!Array.isArray(v) || v.length > 1000) throw new ToolError("lines must be a list (at most 1000).", "invalid");
  const ids = new Set<string>();
  return v.map((x) => {
    const r = x as Rec;
    if (!r || typeof r.id !== "string" || !r.id || ids.has(r.id)) throw new ToolError("Each line needs its own id.", "invalid");
    ids.add(r.id);
    if (typeof r.description !== "string") throw new ToolError("Each line needs a description.", "invalid");
    if (r.kind === "section") return { ...r, kind: "section", description: r.description.slice(0, 500), qty: 0, unitPrice: 0, taxable: false } as DocLine;
    if (num(r.qty) === null || num(r.unitPrice) === null) throw new ToolError(`"${r.description}" needs a quantity and a price.`, "invalid");
    if (r.discount != null) r.discount = cleanAdjust(r.discount, "A line discount");
    return { ...r, description: r.description.slice(0, 2000), taxable: r.taxable !== false } as DocLine;
  });
}

/** The company's details as the web's snapshots carry them (company_settings; colours and tagline aren't shared). */
export function businessFromRow(r: Rec | null): BusinessSettings {
  const s = (k: string) => (typeof r?.[k] === "string" ? (r[k] as string) : "");
  return { name: s("business_name"), address: s("address"), phone: s("phone"), email: s("email"), website: s("website"), estimateTerms: s("terms"), logo: s("logo") };
}

// ---------------------------------------------------------------- reading and writing as the caller

async function docOrFail(ctx: McpContext, id: string): Promise<{ doc: SalesDoc; stamp: string }> {
  const d = await ctx.data.documentForEdit(id);
  if (!d || d.doc.deleted) throw new ToolError("No such quote or invoice that you can see.", "not_found");
  return d;
}

async function jobDocs(data: McpData, projectId: string): Promise<SalesDoc[]> {
  const rows = await data.rows(`/rest/v1/sales_documents?project_id=eq.${enc(projectId)}&deleted=eq.false&select=*&order=created_at.asc&limit=500`, "documents");
  return rows.map((r) => toLocal("salesDocs", r) as unknown as SalesDoc);
}

async function jobPayments(data: McpData, documentId: string): Promise<DocPayment[]> {
  const rows = await data.rows(`/rest/v1/sales_document_payments?document_id=eq.${enc(documentId)}&deleted=eq.false&select=*&limit=500`, "payments");
  return rows.map((r) => toLocal("salesPayments", r) as unknown as DocPayment);
}

/** The money columns withTotals works out (written with every change to lines, taxes, discount, fees or deposit). */
const TOTAL_FIELDS = ["subtotal", "discountTotal", "taxTotal", "total", "amountPaid", "balanceDue", "status", "paidAt"] as const;

/**
 * Write only `fields` of `doc` (never the whole row: a client's answer or a payment that lands in between must not be
 * overwritten), and only while the row is still at `stamp` (the database's own updated_at, read just before).
 */
async function patchDoc(ctx: McpContext, doc: SalesDoc, fields: readonly (keyof SalesDoc)[], stamp: string, now: string): Promise<SalesDoc> {
  const row: Rec = { updated_at: now };
  for (const f of new Set(fields)) row[remoteColumn(f)] = doc[f] ?? null;
  const rows = await ctx.data.patch("sales_documents", `id=eq.${enc(doc.id)}&updated_at=eq.${enc(stamp)}`, row, "document");
  if (!rows.length) throw new ToolError("Someone changed this document while you were editing. Reload it and try again.", "invalid");
  return toLocal("salesDocs", rows[0]) as unknown as SalesDoc;
}

/** The database column of a SalesDoc field (syncMap's own mapping). */
export function remoteColumn(field: keyof SalesDoc): string {
  const marker = "\u0000col";
  const row = toRemote("salesDocs", { [field]: marker });
  const col = Object.keys(row).find((k) => row[k] === marker);
  if (!col) throw new Error(`No column for ${String(field)}`);
  return col;
}

/** The app's copy is older than the database's (both are compared as times: apps keep milliseconds only). */
export function staleStamp(appStamp: string | null | undefined, dbStamp: string): boolean {
  if (!appStamp) return false;
  const a = Date.parse(appStamp);
  const b = Date.parse(dbStamp);
  return !Number.isFinite(a) || !Number.isFinite(b) || a !== b;
}

async function insertRow(data: McpData, table: "sales_documents" | "sales_document_payments" | "document_links", row: Rec, what: string): Promise<"inserted" | "exists"> {
  const r = await data.request(`/rest/v1/${table}?on_conflict=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify(row),
  });
  if (r.ok) return r.status === 201 ? "inserted" : "exists";
  const body = await r.text().catch(() => "");
  if (/lapsed|read.only/i.test(body)) throw new ToolError("This company's Northpin subscription has lapsed, so its jobs are read-only.", "read_only");
  if (r.status === 401 || r.status === 403 || /row-level security/i.test(body)) throw new ToolError(`You can't add ${what} to this job.`, "no_access");
  if (r.status === 409) return "exists";
  throw new ToolError(`Couldn't save the ${what} (${r.status}).`);
}

// ---------------------------------------------------------------- the actions

export interface AppDocResult {
  document: SalesDoc;
  /** The client link, after send. */
  url?: string;
  created?: boolean;
}

const nowOf = (ctx: McpContext) => (ctx.now ?? (() => new Date()))();

/** A draft quote from the job's estimate (Money › Pricing), as the web's "New quote from pricing". */
export async function createQuote(ctx: McpContext, input: { jobId: string; requestId: string }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const id = await stableId("northpin-app-quote", ctx.user.id, input.jobId, input.requestId);
  const prior = await ctx.data.document(id);
  if (prior) return { document: prior, created: false };
  const j = await pricedJob(ctx, input.jobId);
  const ds = j.settings.documents;
  const now = nowOf(ctx);
  const base = newDocument({ id, kind: "quote", project: j.project, settings: ds, now: now.toISOString(), day: today(now) });
  const opts: QuoteBuildOptions = { grouping: ds.grouping, details: ds.lineDetails, detail: ds.detail, includeOptional: true };
  const doc = withTotals({ ...quoteFromEstimate(base, j.estimate, { project: j.project, ...j.plan, catalog: j.catalog, products: j.products }, opts, ds, j.pricing.taxPct ?? 0), status: "draft", number: null });
  const outcome = await insertRow(ctx.data, "sales_documents", toRemote("salesDocs", doc as unknown as Rec), "quote");
  return { document: (await ctx.data.document(id)) ?? doc, created: outcome === "inserted" };
}

/** An empty draft quote or invoice for the job (the client and default terms filled in). */
export async function createBlank(ctx: McpContext, input: { jobId: string; requestId: string; kind: "quote" | "invoice" }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const id = await stableId("northpin-app-blank", ctx.user.id, input.jobId, input.requestId, input.kind);
  const prior = await ctx.data.document(id);
  if (prior) return { document: prior, created: false };
  const project = await jobOrFail(ctx, input.jobId);
  const { documents } = await ctx.data.settings();
  const now = nowOf(ctx);
  const doc = withTotals(newDocument({ id, kind: input.kind, project, settings: documents, now: now.toISOString(), day: today(now) }));
  const outcome = await insertRow(ctx.data, "sales_documents", toRemote("salesDocs", doc as unknown as Rec), input.kind);
  return { document: (await ctx.data.document(id)) ?? doc, created: outcome === "inserted" };
}

/** Save the app's edit of a draft (or a finalized, unsent document). Totals are worked out here. */
export async function saveDocument(ctx: McpContext, input: { id: string; stamp?: string | null; patch: unknown }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const patch = cleanPatch(input.patch);
  const { doc, stamp } = await docOrFail(ctx, input.id);
  const problem = editProblem(doc);
  if (problem) throw new ToolError(problem, "invalid");
  if (staleStamp(input.stamp, stamp)) throw new ToolError("Someone changed this document while you were editing. Reload it and try again.", "invalid");
  const next = { ...doc, ...patch } as SalesDoc;
  const payments = doc.kind === "invoice" ? await jobPayments(ctx.data, doc.id) : [];
  const fields = [...(Object.keys(patch) as (keyof SalesDoc)[]), ...TOTAL_FIELDS];
  const saved = await patchDoc(ctx, withTotals(next, payments), fields, stamp, nowOf(ctx).toISOString());
  return { document: saved };
}

/**
 * Finalize (the database gives the number) and publish a client link, like the web's "Copy link" / "Email": the
 * snapshot and its hash come from the same code. Emailing is the existing /api/documents/email with the token.
 */
export async function sendDocument(ctx: McpContext, input: { id: string; origin: string }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const first = await docOrFail(ctx, input.id);
  let doc = first.doc;
  const stamp = first.stamp;
  if (doc.status === "void") throw new ToolError("This document is void.", "invalid");
  const now = nowOf(ctx).toISOString();
  if (doc.status === "draft") {
    doc = await patchDoc(ctx, { ...doc, status: "sent", issueDate: doc.issueDate || today(nowOf(ctx)) }, ["status", "issueDate"], stamp, now);
  }
  const fresh = await docOrFail(ctx, doc.id);
  doc = fresh.doc;
  if (doc.status === "draft" || !doc.number) throw new ToolError("The database didn't give this document a number. Try again in a minute.");
  const [settings, company] = await Promise.all([ctx.data.settings(), ctx.data.company()]);
  const snapshot = buildDocSnapshot(doc, { settings: settings.documents, business: businessFromRow(company), origin: input.origin, now });
  const token = newToken();
  await insertRow(ctx.data, "document_links", { id: token, document_id: doc.id, project_id: doc.projectId, snapshot }, "client link");
  const old = doc.shareToken;
  const saved = await patchDoc(ctx, { ...doc, shareToken: token, shareHash: snapshotHash(snapshot), sentAt: doc.sentAt ?? now }, ["shareToken", "shareHash", "sentAt"], fresh.stamp, nowOf(ctx).toISOString());
  if (old && old !== token) await ctx.data.request(`/rest/v1/document_links?id=eq.${enc(old)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "revoked", updated_at: now }) }).catch(() => undefined);
  return { document: saved, url: documentUrl(input.origin, token) };
}

export type AppInvoiceHow = { mode: "deposit" | "progress"; pct: number } | { mode: "amount"; amount: number } | { mode: "full" } | { mode: "final" };

/** An invoice from a quote (deposit, progress %, a set amount, everything, or the remaining balance). */
export async function invoiceFromQuoteAction(ctx: McpContext, input: { quoteId: string; requestId: string; how: AppInvoiceHow }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const id = await stableId("northpin-app-invoice", ctx.user.id, input.quoteId, input.requestId);
  const prior = await ctx.data.document(id);
  if (prior) return { document: prior, created: false };
  const { doc: quote } = await docOrFail(ctx, input.quoteId);
  if (quote.kind !== "quote") throw new ToolError("Invoices are made from a quote.", "invalid");
  if (quote.status === "draft" || quote.status === "void" || quote.status === "declined") throw new ToolError("Finalize the quote first (and not a void or declined one).", "invalid");
  const how = input.how as InvoiceMode;
  if ((how.mode === "deposit" || how.mode === "progress") && !(how.pct > 0 && how.pct <= 100)) throw new ToolError("The percentage must be between 0 and 100.", "invalid");
  if (how.mode === "amount" && !(how.amount > 0)) throw new ToolError("The amount must be more than 0.", "invalid");
  const all = await jobDocs(ctx.data, quote.projectId);
  const already = invoicesFromQuote(quote.id, all);
  if (how.mode === "final" && !already.length) throw new ToolError("There's nothing billed on this quote yet: make a full invoice instead.", "invalid");
  const { documents } = await ctx.data.settings();
  const now = nowOf(ctx);
  const inv = invoiceFromQuote(quote, how, { id, now: now.toISOString(), day: today(now), settings: documents, prior: already });
  const outcome = await insertRow(ctx.data, "sales_documents", toRemote("salesDocs", inv as unknown as Rec), "invoice");
  return { document: (await ctx.data.document(id)) ?? inv, created: outcome === "inserted" };
}

/** Record a payment (or a refund, negative) on an invoice; the database works out the invoice's balance and status. */
export async function recordPaymentAction(ctx: McpContext, input: { invoiceId: string; requestId: string; amount: number; date: string; method: string; reference?: string | null; note?: string | null }): Promise<AppDocResult & { paymentId: string }> {
  await requireOffice(ctx);
  const { doc } = await docOrFail(ctx, input.invoiceId);
  if (doc.kind !== "invoice") throw new ToolError("Payments are recorded on invoices.", "invalid");
  if (doc.status === "draft" || doc.status === "void") throw new ToolError("Finalize the invoice before recording a payment (and not a void one).", "invalid");
  if (!Number.isFinite(input.amount) || input.amount === 0 || Math.abs(input.amount) > 100_000_000) throw new ToolError("Enter the amount paid.", "invalid");
  if (!isDay(input.date)) throw new ToolError("date must be YYYY-MM-DD.", "invalid");
  if (!PAYMENT_METHOD_IDS.includes(input.method as PaymentMethod)) throw new ToolError(`method must be one of ${PAYMENT_METHOD_IDS.join(", ")}.`, "invalid");
  const id = await stableId("northpin-app-payment", ctx.user.id, input.invoiceId, input.requestId);
  const now = nowOf(ctx).toISOString();
  const pay: DocPayment = {
    id,
    projectId: doc.projectId,
    documentId: doc.id,
    amount: Math.round(input.amount * 100) / 100,
    date: input.date,
    method: input.method as PaymentMethod,
    reference: input.reference?.slice(0, 200) || null,
    note: input.note?.slice(0, 2000) || null,
    createdAt: now,
    updatedAt: now,
  };
  await insertRow(ctx.data, "sales_document_payments", toRemote("salesPayments", pay as unknown as Rec), "payment");
  const after = await docOrFail(ctx, doc.id);
  return { document: after.doc, paymentId: id };
}

/**
 * The office marks a quote approved or declined, as the web's "Mark approved" / "Mark declined" do (the client said so
 * by phone or text): only the status changes (and a date if it had none). A quote the client signed on its link is
 * locked, and an approved one can't be marked declined.
 */
export async function answerQuote(ctx: McpContext, input: { id: string; accepted: boolean; note?: string | null; paymentMethod?: string | null }): Promise<AppDocResult & { deposit?: SalesDoc | null }> {
  await requireOffice(ctx);
  const { doc, stamp } = await docOrFail(ctx, input.id);
  if (doc.kind !== "quote") throw new ToolError("Only quotes are approved or declined.", "invalid");
  if (doc.status === "void") throw new ToolError("This document is void.", "invalid");
  const want = input.accepted ? "accepted" : "declined";
  if (doc.status === want) {
    // A retry after a dropped connection: finish what the first call may not have (each step happens only once).
    if (input.accepted && doc.options?.officeApproval) return { document: doc, deposit: await afterOfficeApproval(ctx, doc, nowOf(ctx).toISOString()) };
    return { document: doc };
  }
  if (doc.status === "accepted") throw new ToolError("This quote is already approved.", "invalid");
  const now = nowOf(ctx);
  const at = now.toISOString();
  if (!input.accepted) {
    const saved = await patchDoc(ctx, { ...doc, status: want, issueDate: doc.issueDate || today(now) }, ["status", "issueDate"], stamp, at);
    return { document: saved };
  }
  // Mark approved: the same follow-up as a client's approval (officeApproval.ts): stamped, deposit drafted, job approved.
  const approved = markQuoteApproved({ ...doc, issueDate: doc.issueDate || today(now) }, { at, note: input.note, paymentMethod: input.paymentMethod });
  const saved = await patchDoc(ctx, approved, ["status", "issueDate", "options"], stamp, at);
  const deposit = await afterOfficeApproval(ctx, saved, at);
  return { document: saved, deposit };
}

/** A client link (proposal) the office marks approved: the link's approved quote, its deposit draft, the job approved. */
export async function approveProposal(ctx: McpContext, input: { proposalId: string; note?: string | null; paymentMethod?: string | null }): Promise<AppDocResult & { deposit?: SalesDoc | null }> {
  await requireOffice(ctx);
  const rows = await ctx.data.rows(`/rest/v1/proposals?id=eq.${enc(input.proposalId)}&select=id,project_id,snapshot,status&limit=1`, "client link");
  const p = rows[0] as { id: string; project_id: string; snapshot: ProposalSnapshot; status: string } | undefined;
  if (!p) throw new ToolError("No such client link that you can see.", "not_found");
  if (p.snapshot?.kind === "review") throw new ToolError("A plan review isn't a quote.", "invalid");
  const id = proposalQuoteId(p.id);
  const prior = await ctx.data.document(id);
  if (prior) {
    // A retry: finish the deposit and the job if the first call stopped after the quote.
    const deposit = prior.options?.officeApproval && !prior.deleted ? await afterOfficeApproval(ctx, prior, nowOf(ctx).toISOString()) : null;
    return { document: prior, created: false, deposit };
  }
  if (p.status !== "sent" && p.status !== "viewed") throw new ToolError("The client has already answered this link (or it was withdrawn).", "invalid");
  const project = await jobOrFail(ctx, p.project_id);
  const [owner, { documents }] = await Promise.all([companyOf(ctx), ctx.data.settings()]);
  const cat = await ctx.data.catalog(owner);
  const now = nowOf(ctx);
  const at = now.toISOString();
  const base = newDocument({ id, kind: "quote", project, settings: documents, now: at, day: today(now) });
  const quote = withTotals(quoteFromOfficeApproval(base, { id: p.id, snapshot: p.snapshot }, { at, note: input.note, paymentMethod: input.paymentMethod }, { types: cat.catalog, products: cat.products }));
  const outcome = await insertRow(ctx.data, "sales_documents", toRemote("salesDocs", quote as unknown as Rec), "quote");
  const saved = (await ctx.data.document(id)) ?? quote;
  const deposit = outcome === "inserted" ? await afterOfficeApproval(ctx, saved, at) : null;
  return { document: saved, created: outcome === "inserted", deposit };
}

/** After the office approves a quote: the draft deposit invoice (once, by its fixed id) and the job moved to Approved. */
async function afterOfficeApproval(ctx: McpContext, quote: SalesDoc, at: string): Promise<SalesDoc | null> {
  const [all, { documents }] = await Promise.all([jobDocs(ctx.data, quote.projectId), ctx.data.settings()]);
  const draft = autoDepositFor(quote, all.filter((d) => d.id !== quote.id).concat(quote), { now: at, day: at.slice(0, 10), settings: documents });
  let deposit: SalesDoc | null = null;
  if (draft && (await insertRow(ctx.data, "sales_documents", toRemote("salesDocs", draft as unknown as Rec), "invoice")) === "inserted") deposit = (await ctx.data.document(draft.id)) ?? draft;
  // Only a job still in Quoting moves (an installed job stays where it is).
  await ctx.data.patch("projects", `id=eq.${enc(quote.projectId)}&status=eq.estimate`, { status: "approved", updated_at: at }, "job").catch(() => undefined);
  return deposit;
}

/** Void a finalized document (its number stays used; its client link stops working). Drafts are deleted instead. */
export async function voidDocument(ctx: McpContext, input: { id: string }): Promise<AppDocResult> {
  await requireOffice(ctx);
  const { doc, stamp } = await docOrFail(ctx, input.id);
  if (doc.status === "draft") throw new ToolError("Drafts are deleted, not voided.", "invalid");
  if (doc.status === "void") return { document: doc };
  if (doc.kind === "invoice" && doc.amountPaid > 0) throw new ToolError("This invoice has payments. Void or refund them first.", "invalid");
  const now = nowOf(ctx).toISOString();
  const saved = await patchDoc(ctx, { ...doc, status: "void", voidedAt: now }, ["status", "voidedAt"], stamp, now);
  if (doc.shareToken) await ctx.data.request(`/rest/v1/document_links?id=eq.${enc(doc.shareToken)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "revoked", updated_at: now }) }).catch(() => undefined);
  return { document: saved };
}

/** Delete a draft (soft, like every delete). */
export async function deleteDraftAction(ctx: McpContext, input: { id: string }): Promise<{ deleted: true }> {
  await requireOffice(ctx);
  const { doc, stamp } = await docOrFail(ctx, input.id);
  if (doc.status !== "draft") throw new ToolError("Only drafts can be deleted. Void it instead.", "invalid");
  await patchDoc(ctx, { ...doc, deleted: true }, ["deleted"], stamp, nowOf(ctx).toISOString());
  return { deleted: true };
}

