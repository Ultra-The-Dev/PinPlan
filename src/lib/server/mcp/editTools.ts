// The Claude connector's editing tools for the office (server-only): change or delete a DRAFT quote, and change the
// job's Money › Pricing step (the estimate's line overrides). Built like the app does it: the quote editor's lines
// (sections are heading lines; deleting a heading keeps its lines, src/lib/documents.ts moveToSection), withTotals for
// the sums, deleteDraft's rule (drafts only, soft delete), and the Pricing step's upsertEstimateLine /
// removeEstimateOverride (src/lib/store.ts: one row per line key, id `<job id>:<key>`). Written as the signed-in person
// (RLS: office only), never the service role. Issued, sent or answered documents, payments, jobs and photos are never
// changed or deleted here.
import { documentTotals, lineId, wasSent, withTotals } from "@/lib/documents";
import { estimateLineId, money, newestOverride, projectEstimate } from "@/lib/estimate";
import { toLocal, toRemote } from "@/lib/syncMap";
import type { Adjust, DocLine, EstimateLine, SalesDoc } from "@/lib/types";
import { CONFIRM_NOTE, PREVIEW_NOTE } from "./confirm";
import { requireOffice, stableId, type McpContext } from "./context";
import { ToolError } from "./data";
import { editStampAfter } from "./pins";
import { ADDITIONAL_SECTION, estimateOut, pricedJob, quoteDetail } from "./quotes";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

export const MAX_QUOTE_CHANGES = 100;
export const MAX_PRICE_LINES = 100;
const MAX_QTY = 1_000_000;
const MAX_PRICE = 10_000_000;

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const nowOf = (ctx: McpContext) => (ctx.now ?? (() => new Date()))();
const isItem = (l: DocLine) => (l.kind ?? "item") !== "section";

// ---------------------------------------------------------------- quotes: what can be changed

/** Why a quote can't be changed or deleted from Claude, or null when it is a draft nobody has seen. */
export function draftProblem(d: SalesDoc): string | null {
  if (d.status !== "draft" || d.number)
    return `This quote is ${d.number ? `${d.number}, ` : ""}${d.status === "draft" ? "finalized" : d.status}: only drafts can be changed or deleted from Claude. Make a new draft (create_draft_quote), or for work the client already approved, a change order in the app.`;
  if (wasSent(d)) return "The client already has a link to this draft, so it can't be changed or deleted from Claude. Change it in the app, or make a new draft (create_draft_quote).";
  return null;
}

export interface QuoteChange {
  op: "update" | "delete" | "add" | "move";
  line_id?: string;
  description?: string;
  details?: string;
  qty?: number;
  unit_price?: number;
  unit?: string;
  taxable?: boolean;
  optional?: boolean;
  section?: string;
}

export interface QuoteEdit {
  title?: string;
  notes?: string;
  /** value 0: no discount. */
  discount?: { type: "pct" | "fixed"; value: number } | null;
  /** Deposit asked for on acceptance; value 0: none. */
  deposit?: { type: "pct" | "fixed"; value: number } | null;
  changes: QuoteChange[];
}

export interface AppliedEdit {
  doc: SalesDoc;
  added: string[];
  updated: string[];
  deleted: string[];
  moved: string[];
  alreadyGone: string[];
}

const ITEM_FIELDS = ["description", "details", "qty", "unit_price", "unit", "taxable", "optional"] as const;

/** The section heading a name or id points at (case and spacing don't matter), or null. */
function findSection(lines: DocLine[], text: string): DocLine | null {
  const want = text.trim().toLowerCase();
  return lines.find((l) => !isItem(l) && (l.id === text.trim() || l.description.trim().toLowerCase() === want)) ?? null;
}

/** The heading for `text`: the existing one, else a new one at the end (returns the lines with it). */
function ensureSection(lines: DocLine[], text: string, newId: () => string): { lines: DocLine[]; id: string } {
  const found = findSection(lines, text);
  if (found) return { lines, id: found.id };
  const id = newId();
  return { lines: [...lines, { id, kind: "section", description: text.trim(), qty: 0, unitPrice: 0, taxable: false }], id };
}

/** Where a section's lines end (the next heading, or the end). */
function sectionEnd(lines: DocLine[], sectionId: string): number {
  let i = lines.findIndex((l) => l.id === sectionId) + 1;
  while (i < lines.length && isItem(lines[i])) i++;
  return i;
}

/**
 * Apply the changes to a draft quote's copy, in order, as the quote editor would, and work its totals out again
 * (withTotals). `addIds` are the new lines' ids (one per "add", in order); `newId` makes ids for new headings.
 * Throws a ToolError naming the change when one can't be applied: nothing is written then.
 */
export function applyQuoteEdit(doc: SalesDoc, edit: QuoteEdit, addIds: string[], newId: () => string): AppliedEdit {
  let lines = [...(doc.lines ?? [])];
  const out: Omit<AppliedEdit, "doc"> = { added: [], updated: [], deleted: [], moved: [], alreadyGone: [] };
  let adds = 0;
  for (const [i, c] of edit.changes.entries()) {
    const fail = (text: string) => new ToolError(`changes[${i}] (${c.op}${c.line_id ? ` ${c.line_id}` : ""}): ${text} Nothing was changed.`, "invalid");
    const at = c.line_id ? lines.findIndex((l) => l.id === c.line_id) : -1;
    const given = ITEM_FIELDS.filter((k) => c[k] !== undefined);
    if (c.op !== "add" && !c.line_id) throw fail("line_id is required (the line's line_id from get_quote).");
    if (c.op === "add" && c.line_id) throw fail("a new line has no line_id.");
    if ((c.op === "delete" || c.op === "move") && given.length) throw fail(`${c.op} takes only line_id${c.op === "move" ? " and section" : ""}.`);
    if (c.op !== "add" && c.op !== "move" && c.section !== undefined) throw fail('section goes with "add" or "move".');

    if (c.op === "delete") {
      // Deleting is idempotent: a line already gone (a retry, or deleted in the app) is reported, not refused.
      if (at < 0) out.alreadyGone.push(c.line_id!);
      else {
        // A heading goes alone: its lines stay and join the section above (as the quote editor's "Delete heading").
        lines = lines.filter((_, j) => j !== at);
        out.deleted.push(c.line_id!);
      }
      continue;
    }
    if (c.op === "update") {
      if (at < 0) throw fail("no line with this id on the quote. Use get_quote to see the lines and their line_id.");
      if (!given.length) throw fail("nothing to change: give description, details, qty, unit_price, unit, taxable or optional.");
      const before = lines[at];
      if (!isItem(before) && given.some((k) => k !== "description")) throw fail("this is a section heading: only its description (the heading text) can change.");
      const after: DocLine = { ...before };
      if (c.description !== undefined) {
        if (!c.description.trim() && isItem(before)) throw fail("description can't be blank.");
        after.description = c.description.trim();
      }
      if (c.details !== undefined) after.details = c.details.trim() || null;
      if (c.qty !== undefined) after.qty = c.qty;
      if (c.unit_price !== undefined) after.unitPrice = money(c.unit_price);
      if (c.unit !== undefined) after.unit = c.unit.trim() || "each";
      if (c.taxable !== undefined) after.taxable = c.taxable;
      if (c.optional !== undefined) {
        if (c.optional) after.optional = true;
        else delete after.optional;
      }
      lines = lines.map((l, j) => (j === at ? after : l));
      out.updated.push(before.id);
      continue;
    }
    if (c.op === "move") {
      if (at < 0) throw fail("no line with this id on the quote. Use get_quote to see the lines and their line_id.");
      if (!isItem(lines[at])) throw fail("this is a section heading; move the lines instead.");
      if (c.section === undefined) throw fail('section is required: the heading text or its line_id, or "" for the lines above the first heading.');
      let target: string | null = null;
      if (c.section.trim()) {
        const s = ensureSection(lines, c.section, newId);
        lines = s.lines;
        target = s.id;
      }
      const index = lines.findIndex((l) => l.id === c.line_id);
      lines = movedTo(lines, index, target);
      out.moved.push(c.line_id!);
      continue;
    }
    // add
    if (c.description === undefined || !c.description.trim() || c.qty === undefined || c.unit_price === undefined) throw fail("a new line needs description, qty and unit_price.");
    const s = ensureSection(lines, c.section?.trim() ? c.section : ADDITIONAL_SECTION, newId);
    lines = s.lines;
    const id = addIds[adds++];
    const line: DocLine = {
      id,
      kind: "item",
      description: c.description.trim(),
      ...(c.details?.trim() ? { details: c.details.trim() } : {}),
      qty: c.qty,
      unit: c.unit?.trim() || "each",
      unitPrice: money(c.unit_price),
      taxable: c.taxable ?? true,
      ...(c.optional ? { optional: true } : {}),
    };
    const end = sectionEnd(lines, s.id);
    lines = [...lines.slice(0, end), line, ...lines.slice(end)];
    out.added.push(id);
  }

  let next: SalesDoc = { ...doc, lines };
  if (edit.title !== undefined) next.title = edit.title.trim() || null;
  if (edit.notes !== undefined) next.notes = edit.notes.trim() || null;
  if (edit.discount !== undefined) next.discount = edit.discount?.value ? ({ type: edit.discount.type, value: edit.discount.value } as Adjust) : null;
  if (edit.deposit !== undefined) next.deposit = edit.deposit?.value ? ({ type: edit.deposit.type, value: edit.deposit.value } as Adjust) : null;
  next = withTotals(next);
  return { doc: next, ...out };
}

/** moveToSection, but to the end of the section (the heading may have just been added after the line). */
function movedTo(lines: DocLine[], index: number, sectionId: string | null): DocLine[] {
  const line = lines[index];
  const rest = lines.filter((_, i) => i !== index);
  let at: number;
  if (sectionId == null) {
    at = rest.findIndex((l) => !isItem(l));
    if (at < 0) at = rest.length;
  } else at = sectionEnd(rest, sectionId);
  return [...rest.slice(0, at), line, ...rest.slice(at)];
}

/** The ids of the lines a request adds: the same for the same person, quote, request_id and place, so a retry finds them. */
export const addedLineIds = (userId: string, quoteId: string, requestId: string, n: number) =>
  Promise.all(Array.from({ length: n }, (_, i) => stableId("northpin-mcp-quote-line", userId, quoteId, requestId, String(i))));

/** The columns an edit changes, as the app's sync writes them (toRemote), and nothing the server keeps (status, number, links, answers). */
const EDIT_COLUMNS = ["title", "notes", "discount", "deposit", "lines", "subtotal", "discount_total", "tax_total", "total", "amount_paid", "balance_due"];

function editBody(doc: SalesDoc, updatedAt: string): Record<string, unknown> {
  const all = toRemote("salesDocs", doc as unknown as Record<string, unknown>);
  return { ...Object.fromEntries(EDIT_COLUMNS.map((k) => [k, all[k]])), updated_at: updatedAt };
}

const enc = encodeURIComponent;
const draftFilter = (id: string) => `id=eq.${enc(id)}&kind=eq.quote&status=eq.draft&deleted=eq.false&number=is.null`;

async function quoteToEdit(ctx: McpContext, quoteId: string): Promise<{ doc: SalesDoc; stamp: string }> {
  const got = await ctx.data.documentForEdit(quoteId);
  if (!got || got.doc.kind !== "quote" || got.doc.deleted) throw new ToolError(`No quote with id "${quoteId}" that you can see${got?.doc.deleted ? " (it was deleted)" : ""}. Use list_quotes to find the id.`, "not_found");
  const problem = draftProblem(got.doc);
  if (problem) throw new ToolError(problem, "invalid");
  return got;
}

async function updateDraftQuote(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx);
  const quoteId = String(args.quote_id);
  // A field sent as null means "not given", except details (null clears it, as "" does).
  const changes = ((Array.isArray(args.changes) ? args.changes : []) as Record<string, unknown>[]).map(
    (c) => Object.fromEntries(Object.entries(c).flatMap(([k, v]) => (v === null ? (k === "details" ? [[k, ""]] : []) : [[k, v]]))) as unknown as QuoteChange,
  );
  // null means "not given" here too ("" and value 0 clear): a stray null must not wipe the company's standard notes.
  const edit: QuoteEdit = { changes, title: str(args.title), notes: str(args.notes), discount: args.discount ? (args.discount as QuoteEdit["discount"]) : undefined, deposit: args.deposit ? (args.deposit as QuoteEdit["deposit"]) : undefined };
  if (!changes.length && edit.title === undefined && edit.notes === undefined && edit.discount === undefined && edit.deposit === undefined) return toolError("Nothing to change: give changes, title, notes, discount or deposit.");
  const adds = changes.filter((c) => c.op === "add").length;
  const requestId = str(args.request_id)?.trim();
  if (adds && !requestId) return toolError("request_id is required when adding lines, so a retry doesn't add them twice.");
  const addIds = adds ? await addedLineIds(ctx.user.id, quoteId, requestId!, adds) : [];
  const preview = args.preview === true;

  // Written only if the quote is still as read (updated_at); a change made in the app meanwhile means one fresh try.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { doc, stamp } = await quoteToEdit(ctx, quoteId);
    if (addIds.length && doc.lines.some((l) => addIds.includes(l.id)))
      return toolOk({ changed: false, note: "This request_id was already applied to the quote; nothing was changed again.", quote: quoteDetail(doc, ctx.site) });
    const applied = applyQuoteEdit(doc, edit, addIds, lineId);
    if (preview)
      return toolOk({
        preview: true,
        note: PREVIEW_NOTE,
        would_add: applied.added,
        would_update: applied.updated,
        would_delete: applied.deleted,
        would_move: applied.moved,
        already_gone: applied.alreadyGone,
        before: quoteDetail(withTotals(doc), ctx.site),
        after: quoteDetail(applied.doc, ctx.site),
      });
    if (JSON.stringify(applied.doc) === JSON.stringify(withTotals(doc)))
      return toolOk({ changed: false, note: "The quote already says that; nothing was changed.", already_gone: applied.alreadyGone, quote: quoteDetail(doc, ctx.site) });
    const updatedAt = editStampAfter(doc.updatedAt, nowOf(ctx).toISOString());
    const rows = await ctx.data.patch("sales_documents", `${draftFilter(quoteId)}&updated_at=eq.${enc(stamp)}`, editBody(applied.doc, updatedAt), "quotes");
    if (!rows[0]) continue;
    const saved = toLocal("salesDocs", rows[0]) as unknown as SalesDoc;
    const t = documentTotals(saved);
    return toolOk({
      changed: true,
      note: `Draft updated: total ${t.total.toFixed(2)} ${saved.currency}. It's still a draft (no number, not sent); open it in Northpin to review, finalize and send.`,
      added: applied.added,
      updated: applied.updated,
      deleted: applied.deleted,
      moved: applied.moved,
      already_gone: applied.alreadyGone,
      quote: quoteDetail(saved, ctx.site),
    });
  }
  return toolError("The quote was changed in the app meanwhile, so nothing was saved. Read it again with get_quote and retry.");
}

async function deleteDraftQuote(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx);
  const quoteId = String(args.quote_id);
  const got = await ctx.data.documentForEdit(quoteId);
  if (!got || got.doc.kind !== "quote") return toolError(`No quote with id "${quoteId}" that you can see. Use list_quotes to find the id.`);
  if (got.doc.deleted) return toolOk({ deleted: false, note: "This draft was already deleted.", quote_id: quoteId });
  const problem = draftProblem(got.doc);
  if (problem) return toolError(problem.replace("only drafts can be changed or deleted from Claude", "only drafts can be deleted (an issued quote is voided in the app instead)"));
  if (args.preview === true) return toolOk({ preview: true, note: PREVIEW_NOTE, would_delete: quoteDetail(got.doc, ctx.site) });
  const rows = await ctx.data.patch("sales_documents", draftFilter(quoteId), { deleted: true, updated_at: editStampAfter(got.doc.updatedAt, nowOf(ctx).toISOString()) }, "quotes");
  if (!rows[0]) {
    const now = await ctx.data.documentForEdit(quoteId);
    if (now?.doc.deleted) return toolOk({ deleted: false, note: "This draft was already deleted.", quote_id: quoteId });
    return toolError(now ? (draftProblem(now.doc) ?? "The quote was changed in the app meanwhile. Try again.") : "You can't delete this quote.");
  }
  const t = documentTotals(got.doc);
  return toolOk({
    deleted: true,
    note: "Draft deleted: it's gone from the job's quotes in Northpin, and the app has no undo for it. Nothing else changed (the job's pricing and plans stay as they were).",
    quote: { id: got.doc.id, job_id: got.doc.projectId, title: got.doc.title ?? null, total: t.total, currency: got.doc.currency },
  });
}

// ---------------------------------------------------------------- the job's Pricing step (estimate overrides)

interface PriceLineInput {
  key: string;
  unit_price?: number;
  qty?: number;
  description?: string;
  unit?: string;
  included?: boolean;
  /** Sales tax on this line (pins the choice; otherwise material is taxed and labor follows the company setting). */
  taxable?: boolean;
  /** Added lines only: a labor line (the Labor group). */
  labor?: boolean;
  reset?: boolean;
  remove?: boolean;
}

interface AddInput {
  description: string;
  qty: number;
  unit_price: number;
  unit?: string;
  taxable?: boolean;
  labor?: boolean;
}

/** The key of a charge a request adds: the same for the same person, job, request_id and place, so a retry finds it. */
export const addedChargeKey = async (userId: string, jobId: string, requestId: string, i: number) => `custom:${await stableId("northpin-mcp-charge", userId, jobId, requestId, String(i))}`;

/** An override row with the fields changed, stamped after every stored copy of its id (the stale-write guard). */
function overrideRow(rows: EstimateLine[], jobId: string, key: string, patch: Partial<EstimateLine>, now: string): EstimateLine {
  const before = newestOverride(rows, key);
  const id = before?.id ?? estimateLineId(jobId, key);
  const newest = rows.filter((r) => r.id === id).reduce<string | undefined>((m, r) => (!m || Date.parse(r.updatedAt) > Date.parse(m) ? r.updatedAt : m), undefined);
  const base: EstimateLine = before ? { ...before } : { id, projectId: jobId, key, updatedAt: now };
  return { ...base, ...patch, deleted: false, updatedAt: editStampAfter(newest, now) } as EstimateLine;
}

async function setEstimatePrices(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, "The job's pricing is office work in Northpin (Money › Pricing), and your role on the team is technician. Ask the owner or an admin.");
  const jobId = String(args.job_id);
  const lines = ((Array.isArray(args.lines) ? args.lines : []) as Record<string, unknown>[]).map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== null)) as unknown as PriceLineInput);
  const adds = (Array.isArray(args.add) ? args.add : []) as AddInput[];
  const removes = (Array.isArray(args.remove) ? args.remove : []) as string[];
  const laborMode = args.labor_mode === "combined" || args.labor_mode === "separate" ? (args.labor_mode as "combined" | "separate") : undefined;
  if (!lines.length && !adds.length && !removes.length && !laborMode) return toolError("Nothing to change: give lines, add, remove or labor_mode.");
  const requestId = str(args.request_id)?.trim();
  if (adds.length && !requestId) return toolError("request_id is required when adding lines, so a retry doesn't add them twice.");

  const current = await pricedJob(ctx, jobId);
  // A new labor mode for this job (as "Adjust pricing" in the app): the lines below are checked and worked out with it.
  const modeChange = laborMode && laborMode !== current.pricing.laborMode ? laborMode : undefined;
  const jobPricing = modeChange ? { ...(current.project.pricing ?? {}), laborMode: modeChange } : undefined;
  const j = jobPricing
    ? (() => {
        const project = { ...current.project, pricing: jobPricing };
        const pricing = { ...current.settings.pricing, ...jobPricing };
        return { ...current, project, pricing, estimate: projectEstimate({ project, ...current.plan, estimateLines: current.estimateLines }, current.catalog, current.products, pricing, current.takeoff) };
      })()
    : current;
  const rows = j.estimateLines;
  // The keys the Pricing step shows or can show: every line the takeoff makes (removed ones too) and the added charges.
  const base = projectEstimate({ project: j.project, ...j.plan, estimateLines: [] }, j.catalog, j.products, j.pricing, j.takeoff);
  const baseByKey = new Map(base.lines.map((l) => [l.key, l]));
  const liveCustom = new Set(rows.filter((r) => !r.deleted && r.key.startsWith("custom:")).map((r) => r.key));
  const known = (key: string) => baseByKey.has(key) || liveCustom.has(key);
  const unknown = (where: string, key: string) =>
    toolError(`${where} (${key}): no line with this key on the job's pricing. Use get_job_estimate to see the lines and their keys. Nothing was changed.`);

  const now = nowOf(ctx).toISOString();
  const write: EstimateLine[] = [];
  const seen = new Set<string>();
  const removedNow = new Set<string>();
  // As the app's "Remove line" (any line, takeoff or added): an override with removed, which buildEstimate leaves out;
  // a takeoff line comes back with reset.
  const removeLine = (k: string) => {
    if (newestOverride(rows, k)?.removed) return; // already removed
    write.push(overrideRow(rows, jobId, k, { removed: true }, now));
    removedNow.add(k);
  };
  for (const k of removes) {
    if (seen.has(k)) return toolError(`${k} is listed twice. Put each line once.`);
    seen.add(k);
    if (!known(k)) return unknown("remove", k);
    removeLine(k);
  }
  for (const [i, l] of lines.entries()) {
    const where = `lines[${i}]`;
    if (seen.has(l.key)) return toolError(`${where} (${l.key}): this line is listed twice. Put all its changes in one entry.`);
    seen.add(l.key);
    if (!known(l.key)) return unknown(where, l.key);
    const fields = (["unit_price", "qty", "description", "unit", "included", "taxable", "labor"] as const).filter((f) => l[f] !== undefined);
    if (l.remove) {
      if (fields.length || l.reset) return toolError(`${where} (${l.key}): remove goes alone (it takes the line off the pricing).`);
      removeLine(l.key);
      continue;
    }
    if (l.reset) {
      if (fields.length) return toolError(`${where} (${l.key}): reset goes alone (it puts the line back to the takeoff value).`);
      if (l.key.startsWith("custom:")) return toolError(`${where} (${l.key}): an added line has no takeoff value to go back to: change it, or take it off with remove.`);
      // As removeEstimateOverride: every live row for the key (a duplicate left behind would come back).
      for (const r of rows.filter((x) => x.key === l.key && !x.deleted)) write.push({ ...r, deleted: true, updatedAt: editStampAfter(r.updatedAt, now) });
      continue;
    }
    if (!fields.length) return toolError(`${where} (${l.key}): nothing to change: give unit_price, qty, description, unit, included, taxable, labor or reset.`);
    const line = baseByKey.get(l.key);
    if (l.included !== undefined && !line?.optional) return toolError(`${where} (${l.key}): included is only for optional (?) lines; this line always counts.`);
    const patch: Partial<EstimateLine> = {};
    if (l.unit_price !== undefined) patch.unitPrice = money(l.unit_price);
    if (l.qty !== undefined) patch.qty = l.qty;
    if (l.description !== undefined) patch.description = l.description.trim() || null;
    if (l.unit !== undefined) patch.unit = l.unit.trim() || null;
    if (l.included !== undefined) patch.include = l.included;
    if (l.labor !== undefined && !l.key.startsWith("custom:")) return toolError(`${where} (${l.key}): labor can only be set on added lines; takeoff lines are labor or material by what they are.`);
    if (l.taxable !== undefined) patch.taxable = l.taxable;
    if (l.labor !== undefined) patch.labor = l.labor;
    if (newestOverride(rows, l.key)?.removed) return toolError(`${where} (${l.key}): this line was removed from the pricing. ${l.key.startsWith("custom:") ? "Add it again with add." : "Bring it back with reset first."}`);
    write.push(overrideRow(rows, jobId, l.key, patch, now));
  }
  const added: string[] = [];
  const alreadyAdded: string[] = [];
  for (const [i, a] of adds.entries()) {
    if (!a.description.trim()) return toolError(`add[${i}]: description can't be blank.`);
    const key = await addedChargeKey(ctx.user.id, jobId, requestId!, i);
    if (rows.some((r) => r.key === key)) {
      alreadyAdded.push(key);
      continue;
    }
    // As the Pricing step's "Add charge": a custom line ordered by when it was added.
    write.push({ id: estimateLineId(jobId, key), projectId: jobId, key, description: a.description.trim(), qty: a.qty, unit: a.unit?.trim() || "each", unitPrice: money(a.unit_price), ...(a.labor !== undefined ? { labor: a.labor } : {}), ...(a.taxable !== undefined ? { taxable: a.taxable } : {}), sort: Date.parse(now) + i, updatedAt: now });
    added.push(key);
  }

  if (args.preview === true) {
    // The estimate as it would be: the stored rows with these written over them by id.
    const ids = new Set(write.map((r) => r.id));
    const nextRows = [...rows.filter((r) => !ids.has(r.id)), ...write];
    const next = projectEstimate({ project: j.project, ...j.plan, estimateLines: nextRows }, j.catalog, j.products, j.pricing, j.takeoff);
    const before = estimateOut(current, ctx.site);
    const after = estimateOut({ ...j, estimate: next, estimateLines: nextRows }, ctx.site);
    return toolOk({
      preview: true,
      note: PREVIEW_NOTE,
      would_add: added,
      would_remove: [...removedNow],
      ...(modeChange ? { would_set_labor_mode: modeChange } : {}),
      already_added: alreadyAdded,
      changed_lines: lineChanges(before.lines, after.lines),
      before: { subtotal: before.subtotal, tax: before.tax, total: before.total, optional_total: before.optional_total },
      after,
    });
  }

  const notChanged: string[] = [];
  if (jobPricing) {
    const fin = await ctx.data.financeRow(jobId);
    const stamp = editStampAfter(fin?.updatedAt ?? current.project.updatedAt, now);
    const kept = await ctx.data.setJobPricing(jobId, { ...(fin?.pricing ?? {}), laborMode: modeChange }, stamp);
    if (!kept || (kept.pricing as { laborMode?: string } | null)?.laborMode !== modeChange) return toolError("Someone changed this job's pricing in the app at the same moment, so nothing was changed. Read the pricing again and retry.");
  }
  if (write.length) {
    const sent = write.map((r) => toRemote("estimateLines", r as unknown as Record<string, unknown>));
    const stored = new Map((await ctx.data.upsert("estimate_lines", sent, "pricing")).map((r) => [String(r.id), r]));
    // The database keeps a newer copy (stale-write guard) instead of failing: check what it kept.
    for (const s of sent) {
      const got = stored.get(String(s.id));
      if (!got || ["deleted", "removed", "unit_price", "qty", "description", "unit", "include", "taxable", "labor"].some((c) => JSON.stringify(got[c] ?? null) !== JSON.stringify(s[c] ?? null))) notChanged.push(String(s.key));
    }
  }

  const after = await pricedJob(ctx, jobId);
  const note = [
    modeChange ? `Labor mode is now ${modeChange === "separate" ? "separate labor lines (labor untaxed unless the company charges tax on labor)" : "combined install prices (labor taxed with the material)"}.` : null,
    write.length - notChanged.length ? "Pricing updated. Pins and counts are unchanged; quotes already made keep their prices (make a new draft, or edit one with update_draft_quote)." : modeChange ? null : "Nothing needed changing.",
    alreadyAdded.length ? `${alreadyAdded.length} added line(s) were already there from this request_id.` : null,
    notChanged.length ? `Not changed because someone changed them in the app at the same moment: ${notChanged.join(", ")}. Read the pricing again and retry.` : null,
  ].filter(Boolean);
  return toolOk({ note: note.join(" "), added, removed: [...removedNow], not_changed: notChanged, ...estimateOut(after, ctx.site) });
}

type OutLine = ReturnType<typeof estimateOut>["lines"][number];
/** The lines a change adds, removes or alters, before and after (for a preview). */
function lineChanges(before: OutLine[], after: OutLine[]) {
  const b = new Map(before.map((l) => [l.key, l]));
  const a = new Map(after.map((l) => [l.key, l]));
  const pick = (l: OutLine | undefined) => (l ? { description: l.description, qty: l.qty, unit: l.unit, unit_price: l.unit_price, total: l.total, included: l.included, labor: l.labor, taxable: l.taxable } : null);
  return [...new Set([...b.keys(), ...a.keys()])]
    .filter((k) => JSON.stringify(pick(b.get(k))) !== JSON.stringify(pick(a.get(k))))
    .map((k) => ({ key: k, before: pick(b.get(k)), after: pick(a.get(k)) }));
}

// ---------------------------------------------------------------- schemas

const previewField: JsonSchema = { type: "boolean", description: "true: work out and return exactly what would change (before and after), and save nothing." };

const quoteId: JsonSchema = { type: "string", minLength: 1, maxLength: 64, description: "The draft quote's id (from list_quotes or create_draft_quote)." };
const requestId: JsonSchema = { type: "string", minLength: 1, maxLength: 100, description: "Any text you choose for this request (e.g. a UUID). Required when adding lines: retrying with the same request_id doesn't add them twice." };
const qty: JsonSchema = { type: "number", minimum: 0, maximum: MAX_QTY };
const price = (what: string): JsonSchema => ({ type: "number", minimum: -MAX_PRICE, maximum: MAX_PRICE, description: what });

export const EDIT_TOOLS: Tool<McpContext>[] = [
  {
    name: "update_draft_quote",
    title: "Edit a draft quote",
    description:
      `Change a DRAFT quote (no number, not sent): edit lines (description, details, qty, unit_price, unit, taxable, optional), delete lines, add lines (under a section heading: an existing one by text or line_id, else "Additional items"; a heading that doesn't exist yet is added at the end) and move lines to another section; also the title, the notes for the client, a discount and the deposit. Lines are named by line_id from get_quote. Section headings are lines too: deleting one keeps its lines (they join the section above). Changes apply in order, all or nothing; totals are worked out again as the app does. Use it to make a draft match a price already given to the client. A finalized, sent or answered quote can't be changed here: make a new draft or, in the app, a change order. Office only. preview: true shows the quote before and after without saving. ${CONFIRM_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        quote_id: quoteId,
        request_id: requestId,
        preview: previewField,
        title: { type: "string", maxLength: 200, description: "New title (empty = the company's quote label)." },
        notes: { type: "string", maxLength: 4000, description: "Replaces the notes for the client (empty clears them)." },
        discount: {
          type: "object",
          description: "Discount on the whole quote before tax: a percentage or a fixed amount (value 0 removes it).",
          properties: { type: { type: "string", enum: ["pct", "fixed"] }, value: { type: "number", minimum: 0, maximum: MAX_PRICE } },
          required: ["type", "value"],
          additionalProperties: false,
        },
        deposit: {
          type: "object",
          description: "Deposit asked for when the client accepts: a percentage of the total or a fixed amount (value 0 removes it).",
          properties: { type: { type: "string", enum: ["pct", "fixed"] }, value: { type: "number", minimum: 0, maximum: MAX_PRICE } },
          required: ["type", "value"],
          additionalProperties: false,
        },
        changes: {
          type: "array",
          maxItems: MAX_QUOTE_CHANGES,
          description: `Line changes, applied in order (at most ${MAX_QUOTE_CHANGES}). op update: line_id + the fields to change. op delete: line_id. op add: description, qty, unit_price (+ unit, details, taxable, optional, section). op move: line_id + section ("" = above the first heading).`,
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["update", "delete", "add", "move"] },
              line_id: { type: "string", minLength: 1, maxLength: 64, description: "The line's line_id from get_quote (not for add)." },
              description: { type: "string", maxLength: 500 },
              details: { type: "string", maxLength: 1000, description: "Second line under the description (empty clears it)." },
              qty,
              unit_price: price("Price per unit before tax (negative for a credit)."),
              unit: { type: "string", maxLength: 20, description: "each, ft, hr…" },
              taxable: { type: "boolean" },
              optional: { type: "boolean", description: "Shown to the client but not counted in the total." },
              section: { type: "string", maxLength: 200, description: "Section heading text or its line_id (add, move)." },
            },
            required: ["op"],
            additionalProperties: false,
          },
        },
      },
      required: ["quote_id"],
      additionalProperties: false,
    },
    annotations: { title: "Edit a draft quote", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: updateDraftQuote,
  },
  {
    name: "delete_draft_quote",
    title: "Delete a draft quote",
    description:
      `Delete a DRAFT quote (no number, never sent), the same as Delete in the app's quote editor. Finalized, sent or answered quotes can't be deleted (they are voided in the app instead). The job's pricing and plans don't change. Office only. preview: true shows what would be deleted without deleting. ${CONFIRM_NOTE}`,
    inputSchema: { type: "object", properties: { quote_id: quoteId, preview: previewField }, required: ["quote_id"], additionalProperties: false },
    annotations: { title: "Delete a draft quote", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: deleteDraftQuote,
  },
  {
    name: "set_estimate_prices",
    title: "Change a job's pricing",
    description:
      `Change the job's Money › Pricing step, as typing over a value there does: per line (key from get_job_estimate, e.g. dev:wap, prod:<id>, wire:Cat6, labor:<type>, custom:<id>) set the job's labor mode (combined or separate); per line set unit_price, qty, description or unit, taxed or not (taxable), labor or material for added lines, include an optional (?) line in the total (included), or reset it to the takeoff value, or remove any line (takeoff or added; reset brings a takeoff line back); add lines (added charges). Answers with the estimate worked out again, as get_job_estimate does. Pins and counts never change; quotes already made keep their prices. Office only. preview: true shows the changed lines and totals before and after without saving. ${CONFIRM_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 64, description: "The job's id (from list_jobs)." },
        request_id: requestId,
        preview: previewField,
        lines: {
          type: "array",
          maxItems: MAX_PRICE_LINES,
          description: `Changes to lines, one entry per line (at most ${MAX_PRICE_LINES}).`,
          items: {
            type: "object",
            properties: {
              key: { type: "string", minLength: 1, maxLength: 200, description: "The line's key from get_job_estimate." },
              unit_price: price("Price per unit for this job (markup included, as the Pricing step shows it)."),
              qty,
              description: { type: "string", maxLength: 500, description: "Text for the line (empty = the takeoff's)." },
              unit: { type: "string", maxLength: 20 },
              included: { type: "boolean", description: "Optional (?) lines only: count it in the total." },
              reset: { type: "boolean", description: "Back to the takeoff value (drops this job's changes to the line; brings back a removed takeoff line)." },
              taxable: { type: "boolean", description: "Charge sales tax on this line (otherwise material is taxed and labor follows the company's \"Charge sales tax on labor\")." },
              labor: { type: "boolean", description: "Added (custom:) lines only: true puts it in the Labor group, false in Material." },
              remove: { type: "boolean", description: "Take the line off the pricing (any line, e.g. dev:door-contact; reset brings a takeoff line back)." },
            },
            required: ["key"],
            additionalProperties: false,
          },
        },
        add: {
          type: "array",
          maxItems: MAX_PRICE_LINES,
          description: "Lines to add (added charges: permit, programming, extra labor…). Needs request_id.",
          items: {
            type: "object",
            properties: {
              description: { type: "string", minLength: 1, maxLength: 500 },
              qty,
              unit_price: price("Price per unit."),
              unit: { type: "string", maxLength: 20, description: "each, hr, ft… (default each)." },
              labor: { type: "boolean", description: "A labor line (Labor group; taxed only if the company charges tax on labor). Default: material." },
              taxable: { type: "boolean", description: "Pin sales tax on (true) or off (false) for this line; leave out for the default." },
            },
            required: ["description", "qty", "unit_price"],
            additionalProperties: false,
          },
        },
        labor_mode: {
          type: "string",
          enum: ["combined", "separate"],
          description: "This job's labor mode, as Adjust pricing in the app: combined (one installed price per device, labor taxed with the material) or separate (labor as its own lines; labor untaxed unless the company charges tax on labor). Lines in the same call are checked against the new mode, so its labor lines can be removed or changed at once.",
        },
        remove: {
          type: "array",
          maxItems: MAX_PRICE_LINES,
          description: "Keys of lines to take off the pricing (as Remove line in the app; a takeoff line comes back with reset).",
          items: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
    annotations: { title: "Change a job's pricing", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: setEstimatePrices,
  },
];
