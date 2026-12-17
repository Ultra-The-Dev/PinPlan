// What the job, estimate and quote tools share (server-only): links into the app, the job and quote summaries, the
// takeoff per floor, the priced job (loaded as the app has it) and the estimate as get_job_estimate answers it.
import { closetMeta } from "@/lib/catalog";
import { documentTotals } from "@/lib/documents";
import { money, projectEstimate } from "@/lib/estimate";
import { computeTakeoff, type TakeoffBucket } from "@/lib/takeoff";
import type { DeviceType, Project, SalesDoc } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, type McpContext } from "./context";

const enc = encodeURIComponent;

/** The heading extra lines go under on a quote made or edited from Claude. */
export const ADDITIONAL_SECTION = "Additional items";

export const jobLink = (site: string, jobId: string) => `${site}/project?id=${enc(jobId)}`;
export const quoteLink = (site: string, jobId: string, docId: string) => `${site}/project?id=${enc(jobId)}&tab=money&step=quote&doc=${enc(docId)}`;

export const jobSummary = (p: Project, site: string) => ({
  id: p.id,
  client: p.clientName || null,
  address: p.address || null,
  status: p.status,
  updated: p.updatedAt,
  link: jobLink(site, p.id),
});

export function bucketSummary(b: TakeoffBucket, typeById: Map<string, DeviceType>) {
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
export async function pricedJob(ctx: McpContext, jobId: string) {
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

export function quoteSummary(d: SalesDoc, site: string) {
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

export function quoteDetail(d: SalesDoc, site: string) {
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
        ? { line_id: l.id, section: l.description }
        : {
            line_id: l.id,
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


/** The estimate as get_job_estimate answers it (also the answer of set_estimate_prices). */
export function estimateOut(j: Awaited<ReturnType<typeof pricedJob>>, site: string) {
  const e = j.estimate;
  return {
    job: jobSummary(j.project, site),
    currency: j.pricing.currency,
    markup_pct: j.pricing.markupPct,
    labor_mode: j.pricing.laborMode,
    tax_pct: j.pricing.taxPct,
    tax_on_labor: j.pricing.taxLabor !== false,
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
      labor: l.labor,
      taxable: l.taxable,
    })),
    material_total: e.materialSubtotal,
    labor_total: e.laborSubtotal,
    subtotal: e.subtotal,
    taxable_subtotal: e.taxableSubtotal,
    tax: e.tax,
    total: e.total,
    optional_total: e.optionalTotal,
    link: `${jobLink(site, j.project.id)}&tab=money&step=pricing`,
  };
}
