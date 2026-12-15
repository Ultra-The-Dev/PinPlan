// The Claude connector's tools (server-only). Reads go through the person's own token (McpData), and everything is
// worked out with the app's own code: computeTakeoff for counts, projectEstimate for the priced estimate,
// newDocument + quoteFromEstimate for a draft quote ("New quote from job pricing"), documentTotals for quote totals.
// The plan tools (floors, the catalog, adding and updating pins, the job's products) are in pins.ts.
// What the tools never do: issue, number, send or email a document, delete devices, touch payments.
import { closetMeta } from "@/lib/catalog";
import { quoteFromEstimate, type QuoteBuildOptions } from "@/lib/docFromEstimate";
import { documentTotals, lineId, newDocument, today, withTotals } from "@/lib/documents";
import { money, projectEstimate } from "@/lib/estimate";
import { toRemote } from "@/lib/syncMap";
import { computeTakeoff, type TakeoffBucket } from "@/lib/takeoff";
import type { DeviceType, DocGrouping, DocLine, Project, SalesDoc } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, stableId, type McpContext } from "./context";
import { FIELD_TOOLS } from "./fieldTools";
import { JOB_TOOLS, jobDetails, namesCatalog } from "./jobTools";
import { MONEY_TOOLS } from "./moneyTools";
import { alternativeLines, MAX_ALTERNATIVES, OPTIONS_SECTION, PIN_TOOLS, type AlternativeInput } from "./pins";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

export type { McpContext } from "./context";

const JOB_STATUSES = ["estimate", "approved", "installed"];
const QUOTE_STATUSES = ["draft", "sent", "viewed", "accepted", "declined", "void"];
const GROUPINGS: DocGrouping[] = ["category", "floor", "room", "flat"];
export const MAX_EXTRA_LINES = 50;
const MAX_QTY = 1_000_000;
const MAX_PRICE = 10_000_000;

const enc = encodeURIComponent;
export const jobLink = (site: string, jobId: string) => `${site}/project?id=${enc(jobId)}`;
export const quoteLink = (site: string, jobId: string, docId: string) => `${site}/project?id=${enc(jobId)}&tab=money&step=quote&doc=${enc(docId)}`;

const jobSummary = (p: Project, site: string) => ({
  id: p.id,
  client: p.clientName || null,
  address: p.address || null,
  status: p.status,
  updated: p.updatedAt,
  link: jobLink(site, p.id),
});

function bucketSummary(b: TakeoffBucket, typeById: Map<string, DeviceType>) {
  const devices = Object.keys(b.counts)
    .map((id) => {
      const d = typeById.get(id);
      return { type_id: id, name: d?.name ?? id, category: d?.category ?? null, count: b.counts[id], tentative: b.tentative[id] ?? 0 };
    })
    .sort((a, z) => (a.category ?? "").localeCompare(z.category ?? "") || a.name.localeCompare(z.name));
  const closets = Object.entries(b.closets)
    .filter(([, n]) => n)
    .map(([k, n]) => ({ kind: k, name: closetMeta(k).name, count: n }));
  const led = Object.keys(b.ledFt).map((id) => ({ type_id: id, name: typeById.get(id)?.name ?? (id === "led-unassigned" ? "LED strip" : id), feet: b.ledFt[id] }));
  return {
    device_count: devices.reduce((s, d) => s + d.count, 0),
    devices,
    wire_feet: b.wireFt,
    home_runs: b.wireRuns,
    led_feet: led,
    closets,
    unmeasured_runs: b.unmeasuredRuns,
  };
}

/** Everything the estimate is built from, loaded as the app has it (office only). */
async function pricedJob(ctx: McpContext, jobId: string) {
  await requireOffice(ctx);
  const base = await jobOrFail(ctx, jobId);
  const owner = await companyOf(ctx);
  const [project, plan, estimateLines, cat, settings] = await Promise.all([
    ctx.data.withFinance(base),
    ctx.data.plan(jobId),
    ctx.data.estimateLines(jobId),
    ctx.data.catalog(owner),
    ctx.data.settings(),
  ]);
  const pricing = { ...settings.pricing, ...(project.pricing ?? {}) };
  const takeoff = computeTakeoff(plan);
  const estimate = projectEstimate({ project, ...plan, estimateLines }, cat.catalog, cat.products, pricing, takeoff);
  return { project, plan, estimateLines, ...cat, settings, pricing, takeoff, estimate };
}

function quoteSummary(d: SalesDoc, site: string) {
  const t = documentTotals(d);
  return {
    id: d.id,
    job_id: d.projectId,
    number: d.number ?? null,
    title: d.title ?? null,
    status: d.status,
    client: d.client?.name || null,
    issue_date: d.issueDate ?? null,
    valid_until: d.validUntil ?? null,
    currency: d.currency,
    subtotal: t.subtotal,
    tax: t.taxTotal,
    total: t.total,
    updated: d.updatedAt,
    link: quoteLink(site, d.projectId, d.id),
  };
}

function quoteDetail(d: SalesDoc, site: string) {
  const t = documentTotals(d);
  return {
    ...quoteSummary(d, site),
    discount: t.discountTotal,
    fees: t.feeTotal,
    taxes: t.taxLines.map((x) => ({ name: x.name, rate_pct: x.rate, base: x.base, amount: x.amount })),
    deposit: t.deposit,
    optional_total: t.optionalTotal,
    detail: d.options?.detail ?? "lines",
    sections: t.sections.map((s) => ({ title: s.title || "(no section)", total: s.total })),
    lines: (d.lines ?? []).map((l) =>
      (l.kind ?? "item") === "section"
        ? { section: l.description }
        : {
            description: l.description,
            details: l.details || undefined,
            sku: l.sku || undefined,
            qty: l.qty,
            unit: l.unit ?? "each",
            unit_price: l.unitPrice,
            total: t.lineNet[l.id] ?? 0,
            taxable: l.taxable,
            optional: l.optional || undefined,
          },
    ),
    notes: d.notes || null,
    terms: d.terms || null,
  };
}

// ---------------------------------------------------------------- idempotent ids

/** The draft's id: the same for the same person, job and request_id, so a retried call finds the draft it made. */
export async function draftQuoteId(userId: string, jobId: string, requestId: string): Promise<string> {
  return stableId("northpin-mcp-quote", userId, jobId, requestId);
}

export const ADDITIONAL_SECTION = "Additional items";

export interface ExtraLine {
  description: string;
  qty: number;
  unit_price: number;
  unit?: string;
  taxable?: boolean;
}

/** Extra lines under an "Additional items" heading: at the end of that section if the quote has one, else a new one. */
export function appendExtraLines(lines: DocLine[], extra: ExtraLine[]): DocLine[] {
  if (!extra.length) return lines;
  const items: DocLine[] = extra.map((x) => ({
    id: lineId(),
    kind: "item",
    description: x.description.trim(),
    qty: x.qty,
    unit: x.unit?.trim() || "each",
    unitPrice: money(x.unit_price),
    taxable: x.taxable ?? true,
  }));
  const at = lines.findIndex((l) => l.kind === "section" && l.description.trim().toLowerCase() === ADDITIONAL_SECTION.toLowerCase());
  if (at < 0) return [...lines, { id: lineId(), kind: "section", description: ADDITIONAL_SECTION, qty: 0, unitPrice: 0, taxable: false }, ...items];
  let end = at + 1;
  while (end < lines.length && lines[end].kind !== "section") end++;
  return [...lines.slice(0, end), ...items, ...lines.slice(end)];
}

// ---------------------------------------------------------------- schemas

const jobId: JsonSchema = { type: "string", minLength: 1, maxLength: 64, description: "The job's id (from list_jobs)." };
const limit = (max: number, def: number): JsonSchema => ({ type: "integer", minimum: 1, maximum: max, default: def, description: `How many to return (1–${max}, default ${def}).` });

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const int = (v: unknown, def: number) => (typeof v === "number" ? v : def);

export const TOOLS: Tool<McpContext>[] = [
  {
    name: "list_jobs",
    title: "List jobs",
    description: "List the jobs (projects) in the person's Northpin company, newest first: id, client, address, status (estimate, approved, installed), last update and how many devices are placed on the plans.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", maxLength: 100, description: "Text to look for in the client name, address or client email." },
        status: { type: "string", enum: JOB_STATUSES, description: "Only jobs with this status." },
        limit: limit(50, 20),
      },
      additionalProperties: false,
    },
    annotations: { title: "List jobs", ...ro },
    async run(args, ctx) {
      const jobs = await ctx.data.projects({ search: str(args.search), status: str(args.status), limit: int(args.limit, 20) });
      const counts = await ctx.data.deviceCounts(jobs.map((j) => j.id));
      return toolOk({ jobs: jobs.map((j) => ({ ...jobSummary(j, ctx.site), device_count: counts.get(j.id) ?? 0 })) });
    },
  },
  {
    name: "get_job",
    title: "Get a job",
    description:
      "Everything about one job: client contact (name, email, phone; for the office also company and billing address from its quotes and invoices), site address, status, labels, notes, location, the product chosen per device type, closets / racks, and job health as the Overview shows it (devices, checklists, open and overdue tasks, photos, daily logs, for the office the estimate total and unpriced lines, and the one next step with a link). Then the takeoff: devices placed on each floor (plan sheet) by type, tentative (?) devices, cable feet and home runs per cable type, LED feet and closets. Counts come only from devices placed in the app.",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { title: "Get a job", ...ro },
    async run(args, ctx) {
      const project = await jobOrFail(ctx, String(args.job_id));
      // Device names only (no prices); the built-in names if the catalog can't be read.
      const [plan, cat] = await Promise.all([ctx.data.plan(project.id), namesCatalog(ctx)]);
      const takeoff = computeTakeoff(plan);
      const typeById = new Map(cat.catalog.map((d) => [d.id, d]));
      const details = await jobDetails(project, ctx, plan, cat);
      return toolOk({
        ...details,
        floors: takeoff.floors.map((f) => ({ sheet_id: f.sheetId, name: f.name, ...bucketSummary(f, typeById) })),
        total: bucketSummary(takeoff.total, typeById),
      });
    },
  },
  {
    name: "get_job_estimate",
    title: "Get a job's priced estimate",
    description: "The job's priced estimate exactly as the Money › Pricing step shows it: lines (devices or chosen products, optional (?) items, cable, labor, added charges) with quantity, unit price and total, then subtotal, tax and total. Markup is already in the unit prices. Office only (owner and admins).",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { title: "Get a job's priced estimate", ...ro },
    async run(args, ctx) {
      const j = await pricedJob(ctx, String(args.job_id));
      const e = j.estimate;
      const labor = money(e.lines.filter((l) => l.group === "labor" && l.included).reduce((s, l) => s + l.total, 0));
      return toolOk({
        job: jobSummary(j.project, ctx.site),
        currency: j.pricing.currency,
        markup_pct: j.pricing.markupPct,
        labor_mode: j.pricing.laborMode,
        tax_pct: j.pricing.taxPct,
        include_optional_items: j.pricing.includeTentative,
        lines: e.lines.map((l) => ({
          key: l.key,
          group: l.group,
          description: l.description,
          qty: l.qty,
          unit: l.unit,
          unit_price: l.unitPrice,
          total: l.total,
          optional: l.optional,
          included: l.included,
          edited: l.overridden,
        })),
        labor_total: labor,
        subtotal: e.subtotal,
        tax: e.tax,
        total: e.total,
        optional_total: e.optionalTotal,
        link: `${jobLink(ctx.site, j.project.id)}&tab=money&step=pricing`,
      });
    },
  },
  {
    name: "list_quotes",
    title: "List quotes",
    description: "Quotes (estimates sent to clients) in the company, newest first, optionally for one job or one status: number (given when finalized; drafts have none), status, client and totals. Office only.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { ...jobId, description: "Only quotes for this job." },
        status: { type: "string", enum: QUOTE_STATUSES, description: "Only quotes with this status (accepted = approved by the client)." },
        limit: limit(50, 20),
      },
      additionalProperties: false,
    },
    annotations: { title: "List quotes", ...ro },
    async run(args, ctx) {
      await requireOffice(ctx);
      const docs = await ctx.data.quotes({ projectId: str(args.job_id), status: str(args.status), limit: int(args.limit, 20) });
      return toolOk({ quotes: docs.map((d) => quoteSummary(d, ctx.site)) });
    },
  },
  {
    name: "get_quote",
    title: "Get a quote",
    description: "One quote with its sections, lines, taxes and totals. Office only.",
    inputSchema: { type: "object", properties: { quote_id: { type: "string", minLength: 1, maxLength: 64, description: "The quote's id (from list_quotes)." } }, required: ["quote_id"], additionalProperties: false },
    annotations: { title: "Get a quote", ...ro },
    async run(args, ctx) {
      await requireOffice(ctx);
      const d = await ctx.data.document(String(args.quote_id));
      if (!d || d.deleted || d.kind !== "quote") return toolError(`No quote with id "${String(args.quote_id)}" that you can see. Use list_quotes to find the id.`);
      return toolOk({ quote: quoteDetail(d, ctx.site) });
    },
  },
  {
    name: "create_draft_quote",
    title: "Create a draft quote",
    description:
      "Create a DRAFT quote for a job from its current pricing, the same way \"New quote from job pricing\" does in the app (company invoicing settings, sections with subtotals), optionally with extra lines under \"Additional items\" and alternatives: other products offered as optional lines under \"Options\" (pins marked tentative already come out as optional lines). The draft has no number and is not sent: someone in the office reviews, finalizes and sends it in Northpin. Calling again with the same request_id returns the same draft instead of making another. Office only.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        request_id: { type: "string", minLength: 1, maxLength: 100, description: "Any text you choose for this request (e.g. a UUID). Retrying with the same request_id returns the draft already made." },
        title: { type: "string", maxLength: 200, description: "Title on the quote (default: the company's quote label)." },
        notes: { type: "string", maxLength: 4000, description: "Notes for the client, shown above the company's standard quote notes." },
        grouping: { type: "string", enum: GROUPINGS, description: "How lines are grouped into sections: category (default unless the company chose another), floor, room or flat (no sections)." },
        detail: { type: "string", enum: ["lines", "sections"], description: "lines: the client sees every line; sections: only section totals." },
        lines: {
          type: "array",
          maxItems: MAX_EXTRA_LINES,
          description: `Extra lines to add under "${ADDITIONAL_SECTION}" (at most ${MAX_EXTRA_LINES}).`,
          items: {
            type: "object",
            properties: {
              description: { type: "string", minLength: 1, maxLength: 500 },
              qty: { type: "number", minimum: 0, maximum: MAX_QTY },
              unit_price: { type: "number", minimum: -MAX_PRICE, maximum: MAX_PRICE, description: "Price per unit before tax (negative for a credit)." },
              unit: { type: "string", maxLength: 20, description: "each, ft, hr… (default each)." },
              taxable: { type: "boolean", description: "Default true." },
            },
            required: ["description", "qty", "unit_price"],
            additionalProperties: false,
          },
        },
        alternatives: {
          type: "array",
          maxItems: MAX_ALTERNATIVES,
          description: `Other products to offer the client for a device type (a cheaper model, a different system), at most ${MAX_ALTERNATIVES}. Each becomes an optional line under "${OPTIONS_SECTION}" for the same quantity as the plans, priced like the estimate prices products: listed for the client, not counted in the total.`,
          items: {
            type: "object",
            properties: {
              type: { type: "string", minLength: 1, maxLength: 100, description: "Device type: id, letter code or name." },
              product: { type: "string", minLength: 1, maxLength: 200, description: "The other product for that type: id or name (from list_device_types)." },
              note: { type: "string", maxLength: 300, description: "A short note shown under the option (e.g. \"Lower cost, Wi-Fi 6\")." },
            },
            required: ["type", "product"],
            additionalProperties: false,
          },
        },
      },
      required: ["job_id", "request_id"],
      additionalProperties: false,
    },
    annotations: { title: "Create a draft quote", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: createDraftQuote,
  },
  ...PIN_TOOLS,
  ...JOB_TOOLS,
  ...FIELD_TOOLS,
  ...MONEY_TOOLS,
];

async function createDraftQuote(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const jobIdArg = String(args.job_id);
  const requestId = String(args.request_id).trim();
  if (!requestId) return toolError("request_id can't be blank.");
  await requireOffice(ctx);
  const id = await draftQuoteId(ctx.user.id, jobIdArg, requestId);

  const already = async (): Promise<ToolResult | null> => {
    const d = await ctx.data.document(id);
    if (!d) return null;
    if (d.deleted) return toolError("The draft made for this request_id was deleted in Northpin. Use a new request_id to make another one.");
    if (d.projectId !== jobIdArg || d.kind !== "quote") return toolError("This request_id was already used for something else. Use a new request_id.");
    return toolOk({ created: false, note: "A draft for this request_id already exists; nothing new was made.", quote: quoteDetail(d, ctx.site) });
  };
  const existing = await already();
  if (existing) return existing;

  const extra = (Array.isArray(args.lines) ? args.lines : []) as ExtraLine[];
  const alternatives = (Array.isArray(args.alternatives) ? args.alternatives : []) as AlternativeInput[];
  const j = await pricedJob(ctx, jobIdArg);
  const options = alternativeLines(alternatives, { project: j.project, catalog: j.catalog, products: j.products, pricing: j.pricing, takeoff: j.takeoff, laborTaxable: j.settings.documents.laborTaxable });
  if (!j.estimate.lines.length && !extra.length)
    return toolError("This job has nothing priced yet: place devices on its plans in Northpin (or pass extra lines), then try again.");

  const ds = j.settings.documents;
  const now = (ctx.now ?? (() => new Date()))();
  const base = newDocument({ id, kind: "quote", project: j.project, settings: ds, now: now.toISOString(), day: today(now) });
  const opts: QuoteBuildOptions = {
    grouping: (str(args.grouping) as DocGrouping | undefined) ?? ds.grouping,
    details: ds.lineDetails,
    detail: args.detail === "sections" || args.detail === "lines" ? args.detail : ds.detail,
    includeOptional: true,
  };
  let doc = quoteFromEstimate(base, j.estimate, { project: j.project, ...j.plan, catalog: j.catalog, products: j.products }, opts, ds, j.pricing.taxPct ?? 0);
  const title = str(args.title)?.trim();
  const notes = str(args.notes)?.trim();
  doc = withTotals({
    ...doc,
    title: title || null,
    notes: notes ? [notes, doc.notes].filter(Boolean).join("\n\n") : doc.notes,
    lines: [...appendExtraLines(doc.lines, extra), ...options],
    status: "draft",
    number: null,
    internalNotes: `Drafted from Claude on ${now.toISOString().slice(0, 10)}.`,
  });

  const outcome = await ctx.data.insertDocumentIfAbsent(toRemote("salesDocs", doc as unknown as Record<string, unknown>));
  if (outcome === "exists") return (await already()) ?? toolError("Couldn't save the quote. Try again.");
  const saved = await ctx.data.document(id);
  return toolOk({
    created: true,
    note: "Draft saved. It has no number and wasn't sent; open it in Northpin to review, finalize and send.",
    quote: quoteDetail(saved ?? doc, ctx.site),
  });
}
