// The connector's money and company tools (server-only). Office only, like Money in the app and the database's RLS
// (sales_documents, sales_document_payments and change_orders refuse technicians; prices come from the office-only
// price tables): change orders, invoices and every sales document, a job's billing (jobBilling), and the price list.
// get_company is for everyone (names and roles), with the invoicing settings for the office only. Never a link secret,
// a signature, bank details or an integration key.
import { changeOrderTotals, coCode, contractSummary, reasonLabel, sellLines } from "@/lib/changeOrders";
import { CATEGORIES } from "@/lib/catalog";
import { displayStatus, documentTotals, jobBilling, paymentSummary, STATUS_LABEL } from "@/lib/documents";
import { sectionValue } from "@/lib/pricingPrefs";
import { productTitle } from "@/lib/products";
import { normalizeTrades } from "@/lib/trades";
import type { ChangeOrder, DocPayment, SalesDoc } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, roleOf, type McpContext } from "./context";
import type { JobRef } from "./data";
import { clip, int, links, pageOf, ro, schemas, str, textMatches, utcDay } from "./format";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

const MONEY_ONLY = "Quotes, invoices, change orders and prices are handled by the office in Northpin, and your role on the team is technician. Ask the owner or an admin.";
/** Never read: the client link's secret and fingerprint, and the client's signature image. */
const DOC_SECRET = ["share_hash", "signature"];
/** Lists don't need the lines or the texts either. */
const DOC_LIST_OMIT = [...DOC_SECRET, "lines", "fees", "deductions", "notes", "terms", "footer", "internal_notes", "taxes", "discount", "deposit"];
/** A change order's client link and the frozen copy the client sees (with the logo) aren't read. */
const CO_OMIT = ["share_token", "public_view"];

const dayOf = (ctx: McpContext) => utcDay((ctx.now ?? (() => new Date()))());
const jobRefOut = (j: JobRef | undefined) => (j ? { client: j.client || null, address: j.address || null } : null);
const daysPast = (due: string | null | undefined, day: string) => (due && due < day ? Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000) : 0);

// ---------------------------------------------------------------- documents

function docSummary(d: SalesDoc, site: string, day: string, job?: JobRef) {
  const shown = displayStatus(d, day);
  const overdue = shown === "overdue" ? daysPast(d.dueDate, day) : 0;
  return {
    id: d.id,
    job_id: d.projectId,
    ...(job ? { job: jobRefOut(job) } : {}),
    kind: d.kind,
    number: d.number || null,
    title: d.title || null,
    invoice_type: d.kind === "invoice" ? (d.invoiceType ?? "standard") : null,
    status: shown,
    status_label: STATUS_LABEL[shown],
    client: d.client?.name || null,
    issue_date: d.issueDate || null,
    due_date: d.kind === "invoice" ? d.dueDate || null : null,
    valid_until: d.kind === "quote" ? d.validUntil || null : null,
    days_overdue: overdue || null,
    currency: d.currency,
    total: d.total,
    ...(d.kind === "invoice" ? { paid: d.amountPaid, balance: d.balanceDue } : {}),
    sent: !!(d.sentAt || d.shareToken || d.viewedAt) || null,
    viewed_at: d.viewedAt || null,
    updated: d.updatedAt,
    link: links.money(site, d.projectId, d.kind === "quote" ? "quote" : "invoices", d.id),
  };
}

function lineOut(d: SalesDoc) {
  const t = documentTotals(d);
  return {
    lines: (d.lines ?? []).map((l) =>
      (l.kind ?? "item") === "section"
        ? { section: l.description }
        : { description: l.description, details: l.details || null, sku: l.sku || null, qty: l.qty, unit: l.unit ?? "each", unit_price: l.unitPrice, total: t.lineNet[l.id] ?? 0, taxable: l.taxable, optional: l.optional || null },
    ),
    subtotal: t.subtotal,
    discount: t.discountTotal || null,
    fees: (d.fees ?? []).map((f) => ({ label: f.label, amount: f.amount })),
    taxes: t.taxLines.map((x) => ({ name: x.name, rate_pct: x.rate, base: x.base, amount: x.amount })),
    tax: t.taxTotal,
    deductions: (d.deductions ?? []).map((f) => ({ label: f.label, amount: f.amount })),
    total: t.total,
    deposit: t.deposit,
    optional_total: t.optionalTotal || null,
  };
}

/** Documents of one job, or of every job (company-wide lists leave out deleted jobs). */
async function docsFor(ctx: McpContext, jobId: string | undefined, omit: string[], filter = ""): Promise<{ docs: SalesDoc[]; jobs: Map<string, JobRef> | null }> {
  if (jobId) {
    const project = await jobOrFail(ctx, jobId);
    const docs = await ctx.data.jobRows<SalesDoc>("salesDocs", project.id, "documents", omit);
    return { docs, jobs: null };
  }
  const jobs = await ctx.data.jobs();
  const docs = (await ctx.data.companyRows<SalesDoc>("salesDocs", filter, "documents", omit)).filter((d) => jobs.has(d.projectId));
  return { docs, jobs };
}

const DOC_STATUSES = ["draft", "ready", "sent", "viewed", "accepted", "declined", "partially_paid", "paid", "overdue", "expired", "void"];

async function listDocuments(args: Record<string, unknown>, ctx: McpContext, kinds?: string[]): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const day = dayOf(ctx);
  const want = kinds ?? (str(args.kind) ? [String(args.kind)] : null);
  const { docs, jobs } = await docsFor(ctx, str(args.job_id), DOC_LIST_OMIT, want ? `&kind=in.(${want.join(",")})` : "");
  const since = str(args.since);
  const list = docs
    .filter((d) => !want || want.includes(d.kind))
    .filter((d) => !str(args.status) || displayStatus(d, day) === args.status || (args.status === "sent" && d.status === "sent"))
    .filter((d) => !since || (d.issueDate ?? d.createdAt.slice(0, 10)) >= since)
    .filter((d) => textMatches([d.number, d.title, d.client?.name, d.client?.company, d.client?.email], str(args.text)))
    .sort((a, b) => (b.issueDate ?? "").localeCompare(a.issueDate ?? "") || b.updatedAt.localeCompare(a.updatedAt));
  const { page, total, next_offset } = pageOf(list, int(args.offset, 0), int(args.limit, 50));
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
  const owed = list.filter((d) => d.kind === "invoice" && d.status !== "draft" && d.status !== "void");
  return toolOk({
    today: day,
    total,
    next_offset,
    ...(owed.length ? { open_balance: sum(owed.map((d) => Math.max(0, d.balanceDue))), overdue_balance: sum(owed.filter((d) => displayStatus(d, day) === "overdue").map((d) => d.balanceDue)) } : {}),
    documents: page.map((d) => docSummary(d, ctx.site, day, jobs?.get(d.projectId))),
  });
}

async function getDocument(args: Record<string, unknown>, ctx: McpContext, field: string, kinds: string[], what: string, listTool: string): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const id = String(args[field]);
  const d = await ctx.data.rowById<SalesDoc>("salesDocs", id, what, DOC_SECRET);
  if (!d || d.deleted || !kinds.includes(d.kind)) return toolError(`No ${what} with id "${id}" that you can see. Use ${listTool} or search to find it.`);
  await jobOrFail(ctx, d.projectId);
  const day = dayOf(ctx);
  const [payRows, credits] = await Promise.all([
    d.kind === "invoice" ? ctx.data.rows(`/rest/v1/sales_document_payments?document_id=eq.${encodeURIComponent(d.id)}&deleted=eq.false&select=id,amount,paid_on,method,reference,note,voided&order=paid_on.asc`, "payments") : Promise.resolve([]),
    d.kind === "invoice" ? ctx.data.rows(`/rest/v1/sales_documents?converted_from=eq.${encodeURIComponent(d.id)}&kind=eq.credit_note&deleted=eq.false&select=id,number,status,total`, "credit notes") : Promise.resolve([]),
  ]);
  const payments: Pick<DocPayment, "amount" | "date" | "voided">[] = payRows.map((p) => ({ amount: Number(p.amount) || 0, date: String(p.paid_on ?? ""), voided: !!p.voided }));
  const s = d.kind === "invoice" ? paymentSummary(d.total, payments, credits.map((c) => ({ total: Number(c.total) || 0, status: String(c.status) as SalesDoc["status"] }))) : null;
  return toolOk({
    [what.replace(/ /g, "_")]: {
      ...docSummary(d, ctx.site, day),
      client: { name: d.client?.name || null, company: d.client?.company || null, email: d.client?.email || null, phone: d.client?.phone || null, billing_address: d.client?.billingAddress || null, site_address: d.client?.siteAddress || null },
      terms_days: d.termsDays ?? null,
      ...lineOut(d),
      ...(s ? { paid: s.paid, credited: s.credited || null, balance: s.balance, paid_on: s.paidOn } : {}),
      payments: payRows.length ? payRows.map((p) => ({ date: p.paid_on, amount: Number(p.amount) || 0, method: p.method, reference: p.reference || null, note: p.note || null, voided: p.voided || null })) : null,
      credit_notes: credits.length ? credits.map((c) => ({ id: c.id, number: c.number || null, status: c.status, total: Number(c.total) || 0 })) : null,
      made_from: d.convertedFrom || null,
      billed_pct: d.billedPct ?? null,
      notes: d.notes || null,
      terms: clip(d.terms, 1500) || null,
      internal_notes: d.internalNotes || null,
      client_answer: d.respondedAt ? { at: d.respondedAt, signer: d.signerName || null, note: d.clientNote || null } : null,
    },
  });
}

// ---------------------------------------------------------------- change orders

function coSummary(c: ChangeOrder, site: string, job?: JobRef) {
  const t = changeOrderTotals(c);
  return {
    id: c.id,
    job_id: c.projectId,
    ...(job ? { job: jobRefOut(job) } : {}),
    number: coCode(c.number),
    title: c.title,
    reason: reasonLabel(c.reason),
    status: c.status,
    total: t.total,
    schedule_days: c.scheduleDays ?? null,
    sent_at: c.sentAt || null,
    answered_at: c.respondedAt || null,
    approved_by: c.status === "approved" ? c.approvedName || null : null,
    updated: c.updatedAt,
    link: links.money(site, c.projectId, "changes"),
  };
}

async function changeOrdersFor(ctx: McpContext, jobId: string | undefined, filter = "") {
  if (jobId) {
    const project = await jobOrFail(ctx, jobId);
    return { cos: await ctx.data.jobRows<ChangeOrder>("changeOrders", project.id, "change orders", CO_OMIT), jobs: null as Map<string, JobRef> | null };
  }
  const jobs = await ctx.data.jobs();
  return { cos: (await ctx.data.companyRows<ChangeOrder>("changeOrders", filter, "change orders", CO_OMIT)).filter((c) => jobs.has(c.projectId)), jobs };
}

async function listChangeOrders(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const status = str(args.status);
  const { cos, jobs } = await changeOrdersFor(ctx, str(args.job_id), status ? `&status=eq.${encodeURIComponent(status)}` : "");
  const list = cos.filter((c) => !status || c.status === status).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const { page, total, next_offset } = pageOf(list, int(args.offset, 0), int(args.limit, 50));
  const sums = contractSummary(0, list);
  return toolOk({ total, next_offset, approved_total: sums.approved, pending_total: sums.pending, change_orders: page.map((c) => coSummary(c, ctx.site, jobs?.get(c.projectId))) });
}

async function getChangeOrder(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const c = await ctx.data.rowById<ChangeOrder>("changeOrders", String(args.change_order_id), "change order", CO_OMIT);
  if (!c || c.deleted) return toolError(`No change order with id "${String(args.change_order_id)}" that you can see. Use list_change_orders or search to find it.`);
  await jobOrFail(ctx, c.projectId);
  const t = changeOrderTotals(c);
  return toolOk({
    change_order: {
      ...coSummary(c, ctx.site),
      description: c.description || null,
      lines: sellLines(c).map((l) => ({ description: l.description, qty: l.qty, unit: l.unit, unit_price: l.unitPrice, total: l.total, cost: l.cost !== l.total ? l.cost : null, taxable: l.taxable })),
      markup_pct: c.markupPct ?? null,
      tax_pct: c.taxPct ?? null,
      subtotal: t.subtotal,
      markup: t.markup || null,
      tax: t.tax,
      client_comment: c.clientComment || null,
      rfi_id: c.rfiId || null,
      pin_ids: c.markerIds?.length ? c.markerIds : null,
      photo_ids: c.photoIds?.length ? c.photoIds : null,
      created_by: c.createdBy || null,
      created: c.createdAt,
    },
  });
}

// ---------------------------------------------------------------- billing

async function getJobBilling(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const project = await jobOrFail(ctx, String(args.job_id));
  const [docs, cos, settings] = await Promise.all([
    ctx.data.jobRows<SalesDoc>("salesDocs", project.id, "documents", [...DOC_SECRET, "lines", "fees", "deductions", "notes", "terms", "footer", "internal_notes"]),
    ctx.data.jobRows<ChangeOrder>("changeOrders", project.id, "change orders", CO_OMIT),
    ctx.data.settings().catch(() => null),
  ]);
  const day = dayOf(ctx);
  const co = contractSummary(0, cos);
  const b = jobBilling(docs, co.approved);
  const invoices = docs.filter((d) => d.kind !== "quote").sort((a, b2) => (a.issueDate ?? "").localeCompare(b2.issueDate ?? ""));
  return toolOk({
    job_id: project.id,
    currency: b.quote?.currency ?? settings?.pricing.currency ?? "USD",
    approved_quote: b.quote ? { id: b.quote.id, number: b.quote.number || null, total: b.quote.total, link: links.money(ctx.site, project.id, "quote", b.quote.id) } : null,
    approved_change_orders: co.approved,
    pending_change_orders: co.pending || null,
    contract: b.contract,
    billed: b.billed,
    paid: b.paid,
    unpaid: b.unpaid,
    left_to_bill: b.leftToBill,
    note: b.quote ? "contract = approved quote + approved change orders; billed = finalized invoices less credit notes." : "No approved quote yet, so there's no contract to bill against (contract and left_to_bill are left out).",
    invoices: invoices.map((d) => docSummary(d, ctx.site, day)),
    link: links.money(ctx.site, project.id, "invoices"),
  });
}

// ---------------------------------------------------------------- price list

async function listPriceList(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, MONEY_ONLY);
  const owner = await companyOf(ctx);
  const [{ catalog, products }, settings] = await Promise.all([ctx.data.catalog(owner, true), ctx.data.settings()]);
  const q = str(args.search)?.trim();
  const p = settings.pricing;
  const types = catalog
    .filter((d) => !d.archived && !(d as { deleted?: boolean }).deleted)
    .filter((d) => !args.category || d.category === args.category)
    .filter((d) => !q || d.symbol.toLowerCase() === q.toLowerCase() || textMatches([d.name, d.id, d.abbrev, ...products.filter((x) => x.deviceTypeId === d.id).map((x) => `${productTitle(x)} ${x.sku ?? ""}`)], q));
  const cable = products.filter((x) => x.deviceTypeId.startsWith("wire:") && !x.archived);
  return toolOk({
    currency: p.currency,
    markup_pct: p.markupPct,
    tax_pct: p.taxPct,
    tax_on_labor: p.taxLabor !== false,
    labor_mode: p.laborMode,
    include_optional_items: p.includeTentative,
    note: "Prices are the company's before markup (unit = material, labor = per unit). The estimate adds markup to material, and labor per labor_mode (combined into each line, or separate lines). A job can override these in Money › Pricing.",
    cable_prices_per_ft: p.wirePrices,
    device_types: types.map((d) => ({
      id: d.id,
      name: d.name,
      code: d.symbol,
      category: d.category,
      unit: d.unit,
      unit_price: d.unitPrice,
      labor_price: d.laborPrice,
      products: products.filter((x) => x.deviceTypeId === d.id && !x.archived).map((x) => ({ id: x.id, name: productTitle(x), sku: x.sku || null, unit_price: x.unitPrice, labor_price: x.laborPrice, notes: x.notes || null })),
    })),
    cable_products: q || args.category ? null : cable.map((x) => ({ id: x.id, cable: x.deviceTypeId.slice(5), name: productTitle(x), sku: x.sku || null, price_per_ft: x.unitPrice, labor_per_ft: x.laborPrice })),
    link: `${ctx.site}/catalog`,
  });
}

// ---------------------------------------------------------------- company

async function getCompany(_args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const role = await roleOf(ctx);
  const office = role !== "tech";
  const [company, team, settings] = await Promise.all([ctx.data.company().catch(() => null), ctx.data.team().catch(() => null), office ? ctx.data.settings().catch(() => null) : Promise.resolve(null)]);
  const soloTrades = sectionValue(company?.preferences, "trades");
  const trades = normalizeTrades(team?.trades?.length ? team.trades : Array.isArray(soloTrades) ? (soloTrades as string[]) : []);
  const s = (k: string) => (typeof company?.[k] === "string" && company[k] ? String(company[k]) : null);
  const ds = settings?.documents;
  return toolOk({
    company: { name: s("business_name") ?? team?.name ?? null, phone: s("phone"), email: s("email"), website: s("website"), address: s("address") },
    trades,
    your_role: role ?? "owner (works alone)",
    team: team
      ? {
          name: team.name,
          members: team.members.map((m) => ({ name: m.name || null, role: m.role, ...(office ? { email: m.email } : {}), you: m.userId === ctx.user.id || null })),
        }
      : null,
    ...(ds && settings
      ? {
          invoicing: {
            currency: ds.currency,
            quote: { label: ds.kinds.quote.label, number_format: ds.kinds.quote.format, valid_days: ds.quoteValidDays || null, deposit_pct: ds.depositPct || null, signature_required: ds.signatureOnQuotes || null },
            invoice: { label: ds.kinds.invoice.label, number_format: ds.kinds.invoice.format, payment_terms_days: ds.paymentTermsDays, late_fee: ds.lateFee || null },
            credit_note: { label: ds.kinds.credit_note.label, number_format: ds.kinds.credit_note.format },
            taxes: ds.taxes.map((x) => ({ name: x.name, rate_pct: x.rate, default: x.default })),
            labor_taxable: ds.laborTaxable,
            quote_terms: clip(ds.kinds.quote.terms, 600) || null,
            invoice_terms: clip(ds.kinds.invoice.terms, 600) || null,
          },
          pricing: { markup_pct: settings.pricing.markupPct, tax_pct: settings.pricing.taxPct, tax_on_labor: settings.pricing.taxLabor !== false, labor_mode: settings.pricing.laborMode, currency: settings.pricing.currency },
        }
      : {}),
    note: office ? null : "Invoicing settings and prices are for the office only.",
    link: `${ctx.site}/settings`,
  });
}

// ---------------------------------------------------------------- tools

const optionalJob: JsonSchema = { ...schemas.jobId, description: "Only this job (default: every job you can see)." };
const listInput = (extra: Record<string, JsonSchema>) => ({
  type: "object" as const,
  properties: { job_id: optionalJob, ...extra, limit: schemas.limit(200, 50), offset: schemas.offset },
  additionalProperties: false,
});
const docStatus: JsonSchema = { type: "string", enum: DOC_STATUSES, description: "Only this status as the app shows it (ready = finalized, not sent yet; overdue and expired are worked out from the dates)." };

export const MONEY_TOOLS: Tool<McpContext>[] = [
  {
    name: "list_invoices",
    title: "List invoices",
    description:
      "Invoices and credit notes on one job or across every job, newest first: number, type (standard, deposit, progress, final), status as the app shows it (draft, ready, sent, viewed, partially_paid, paid, overdue, void), client, issue and due dates, days overdue, total, paid and balance, with the open and overdue balance of the list. Office only.",
    inputSchema: listInput({ status: docStatus, since: schemas.day("Issued on or after"), text: { type: "string", maxLength: 100, description: "Words in the number, title or client." } }),
    annotations: { title: "List invoices", ...ro },
    run: (args, ctx) => listDocuments(args, ctx, ["invoice", "credit_note"]),
  },
  {
    name: "get_invoice",
    title: "Get an invoice",
    description: "One invoice or credit note: client, lines, fees, taxes, deductions, totals, payments received (date, amount, method, reference), credit notes against it, balance, due date and days overdue. Office only.",
    inputSchema: { type: "object", properties: { invoice_id: schemas.id("The invoice's id (from list_invoices or search).") }, required: ["invoice_id"], additionalProperties: false },
    annotations: { title: "Get an invoice", ...ro },
    run: (args, ctx) => getDocument(args, ctx, "invoice_id", ["invoice", "credit_note"], "invoice", "list_invoices"),
  },
  {
    name: "list_documents",
    title: "List quotes, invoices and credit notes",
    description: "Every sales document (quotes, invoices, credit notes) on one job or across every job, filtered by kind, status, issue date or words, newest first, with totals and balances. Office only.",
    inputSchema: listInput({ kind: { type: "string", enum: ["quote", "invoice", "credit_note"] }, status: docStatus, since: schemas.day("Issued on or after"), text: { type: "string", maxLength: 100 } }),
    annotations: { title: "List quotes, invoices and credit notes", ...ro },
    run: (args, ctx) => listDocuments(args, ctx),
  },
  {
    name: "get_job_billing",
    title: "Get a job's billing",
    description: "A job's money at a glance, as Money › Invoices shows it: approved quote, approved and pending change orders, contract, billed, paid, unpaid, left to bill, and its invoices and credit notes. Office only.",
    inputSchema: { type: "object", properties: { job_id: schemas.jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { title: "Get a job's billing", ...ro },
    run: getJobBilling,
  },
  {
    name: "list_change_orders",
    title: "List change orders",
    description: "Change orders on one job or across every job: number (CO-003), title, reason, status (draft, sent, approved, rejected, void), total with tax, schedule days, sent and answered dates, who approved; with the approved and pending totals. Office only.",
    inputSchema: listInput({ status: { type: "string", enum: ["draft", "sent", "approved", "rejected", "void"] } }),
    annotations: { title: "List change orders", ...ro },
    run: listChangeOrders,
  },
  {
    name: "get_change_order",
    title: "Get a change order",
    description: "One change order: description, lines at client prices (and cost where markup applies), markup, tax, totals, the client's comment and linked RFI, devices and photos. Office only.",
    inputSchema: { type: "object", properties: { change_order_id: schemas.id("The change order's id (from list_change_orders or search).") }, required: ["change_order_id"], additionalProperties: false },
    annotations: { title: "Get a change order", ...ro },
    run: getChangeOrder,
  },
  {
    name: "list_price_list",
    title: "Get the price list",
    description: "The company's price list: device types with unit and labor prices and their products (brand + model, SKU, prices), cable prices per foot and cable products, and the pricing settings (currency, markup %, tax %, labor mode, optional items included or not). Office only.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: CATEGORIES.map((c) => c.id), description: "Only this category." },
        search: { type: "string", maxLength: 100, description: "Words in a type's name or code, or a product's brand, model or SKU." },
      },
      additionalProperties: false,
    },
    annotations: { title: "Get the price list", ...ro },
    run: listPriceList,
  },
  {
    name: "get_company",
    title: "Get the company",
    description: "The person's company: business details (name, phone, email, website, address), trades, their own role, the team (names and roles; emails for the office), and for the office the invoicing settings (labels, number formats, payment terms, quote validity, deposit, taxes, standard terms) and pricing defaults. No bank details or keys.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Get the company", ...ro },
    run: getCompany,
  },
];

