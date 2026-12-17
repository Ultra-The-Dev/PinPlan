// Sales tax per line and the Material / Labor split. The same cases are priced in
// ios/PinPlanCore/Tests/PinPlanCoreTests/EstimateTaxTests.swift and must give the same numbers.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { linesToItems } from "@/lib/billdu/mapping";
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { applyPricingSection } from "@/lib/pricingPrefs";
import { quoteFromEstimate, quoteVsPricing, categorySection } from "@/lib/docFromEstimate";
import { documentTotals, newDocument, normalizeDocSettings } from "@/lib/documents";
import { buildEstimate, estimateCsv, money } from "@/lib/estimate";
import { buildSnapshot, proposalTotals } from "@/lib/proposal";
import { toLocal, toRemote, TABLES } from "@/lib/syncMap";
import type { Takeoff, TakeoffBucket } from "@/lib/takeoff";
import type { EstimateLine, PricingSettings, Project } from "@/lib/types";

const ts = "2026-12-01T00:00:00.000Z";
const bucket = (patch: Partial<TakeoffBucket>): TakeoffBucket => ({
  counts: {}, tentative: {}, ledFt: {}, ledTentativeFt: {}, ledZones: 0, ledTotalFt: 0, stairFt: 0, stairSteps: 0,
  wireFt: {}, wireRuns: {}, closets: { equipment: 0, switch: 0, rack: 0 }, unmeasuredRuns: 0, ...patch,
});
const takeoff = (patch: Partial<TakeoffBucket>): Takeoff => ({ floors: [], total: bucket(patch) });
const line = (id: string, key: string, extra: Partial<EstimateLine>): EstimateLine => ({ id, projectId: "p", key, updatedAt: ts, ...extra });

/**
 * The owner's proposal: 32 added charges, $25,387.96 in all, of which $12,902.96 is equipment (taxed at 8.875%) and
 * $12,485.00 is labor (not taxed: "Charge sales tax on labor" off).
 */
function ownerLines(): EstimateLine[] {
  const out: EstimateLine[] = [];
  // Material: 19 × (4 × $150.00) + 1 × $1,502.96 = $12,902.96.
  for (let i = 0; i < 19; i++) out.push(line(`m${i}`, `custom:m${i}`, { description: `Equipment ${i + 1}`, qty: 4, unit: "each", unitPrice: 150, sort: i + 1 }));
  out.push(line("m19", "custom:m19", { description: "Rack and patch panel", qty: 1, unit: "each", unitPrice: 1502.96, sort: 20 }));
  // Labor: 11 × (8 hr × $125.00) + 1 × $1,485.00 = $12,485.00.
  for (let i = 0; i < 11; i++) out.push(line(`l${i}`, `custom:l${i}`, { description: `Install labor ${i + 1}`, qty: 8, unit: "hr", unitPrice: 125, labor: true, sort: 21 + i }));
  out.push(line("l11", "custom:l11", { description: "Programming and system setup", qty: 1, unit: "each", unitPrice: 1485, labor: true, sort: 32 }));
  return out;
}

const pricing = (patch: Partial<PricingSettings> = {}): PricingSettings => ({ ...DEFAULT_SETTINGS.pricing, taxPct: 8.875, ...patch });

describe("the owner's example: tax on material only", () => {
  const est = buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "separate", taxLabor: false }), ownerLines());

  it("comes to $25,387.96 + $1,145.14 tax = $26,533.10", () => {
    expect(est.lines).toHaveLength(32);
    expect(est.subtotal).toBe(25387.96);
    expect(est.materialSubtotal).toBe(12902.96);
    expect(est.laborSubtotal).toBe(12485);
    expect(est.taxableSubtotal).toBe(12902.96);
    expect(est.tax).toBe(money((12902.96 * 8.875) / 100));
    expect(est.tax).toBe(1145.14);
    expect(est.total).toBe(26533.1);
  });

  it("marks labor charges as labor and untaxed, equipment as material and taxed", () => {
    expect(est.lines.filter((l) => l.labor)).toHaveLength(12);
    expect(est.lines.every((l) => l.labor === !l.taxable)).toBe(true);
    expect(est.lines.some((l) => l.taxSet)).toBe(false);
  });

  it("taxes everything with the setting on (the default), as before", () => {
    const on = buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "separate" }), ownerLines());
    expect(on.taxableSubtotal).toBe(25387.96);
    expect(on.tax).toBe(money((25387.96 * 8.875) / 100));
    expect(on.total).toBe(money(25387.96 + on.tax));
  });

  it("makes a quote with the same total, labor under Labor and untaxed", () => {
    const settings = normalizeDocSettings({}, "USD");
    const project: Project = { id: "p", clientName: "C", address: "1 Sample Rd", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts };
    const base = { ...newDocument({ id: "q1", kind: "quote", project, settings, now: ts, day: ts.slice(0, 10) }), taxes: [] };
    const job = { project, sheets: [], markers: [], runs: [], closets: [], catalog: seedCatalog(), products: [] };
    const doc = quoteFromEstimate(base, est, job, { grouping: "category", details: false, detail: "lines", includeOptional: false }, settings, 8.875);
    const t = documentTotals(doc);
    expect(t.subtotal).toBe(25387.96);
    expect(t.taxTotal).toBe(1145.14);
    expect(quoteVsPricing(doc, est)).toBe(0);
    const sections = doc.lines.filter((l) => l.kind === "section").map((l) => l.description);
    expect(sections).toContain("Labor");
    const labor = doc.lines.filter((l) => l.kind === "item" && l.description.startsWith("Install labor"));
    expect(labor).toHaveLength(11);
    expect(labor.every((l) => !l.taxable)).toBe(true);
  });

  it("with the company's own document taxes, untaxes labor when either setting says so", () => {
    const project: Project = { id: "p", clientName: "C", address: "1 Sample Rd", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts };
    const job = { project, sheets: [], markers: [], runs: [], closets: [], catalog: seedCatalog(), products: [] };
    const opts = { grouping: "category" as const, details: false, detail: "lines" as const, includeOptional: false };
    const make = (laborTaxable: boolean, e = est) => {
      const settings = normalizeDocSettings({ taxes: [{ id: "st", name: "Sales tax", rate: 8.875, default: true }], laborTaxable }, "USD");
      const base = newDocument({ id: "q1", kind: "quote", project, settings, now: ts, day: ts.slice(0, 10) });
      return documentTotals(quoteFromEstimate(base, e, job, opts, settings, 8.875));
    };
    expect(make(true).taxTotal).toBe(1145.14);
    expect(make(false).taxTotal).toBe(1145.14);
    const on = buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "separate" }), ownerLines());
    expect(make(true, on).taxTotal).toBe(on.tax);
    expect(make(false, on).taxTotal).toBe(1145.14);
  });

  it("puts a labor charge under Labor when the quote is grouped by category", () => {
    expect(categorySection({ key: "custom:x", group: "custom", description: "Programming", labor: true }, new Map())).toBe("Labor");
    expect(categorySection({ key: "custom:x", group: "custom", description: "Programming" }, new Map())).toBe("Additional items");
  });

  it("sends the client proposal with untaxed labor lines and the same total", () => {
    const snap = buildSnapshot({ project: { id: "p", clientName: "C", address: "A", status: "estimate", billduDocs: [], createdAt: ts, updatedAt: ts }, sheets: [], catalog: seedCatalog(), takeoff: takeoff({}), estimate: est, business: DEFAULT_SETTINGS.business, currency: "USD", taxPct: 8.875, validDays: 30, detail: "lines", depositPct: null });
    expect(snap.lines.filter((l) => l.taxable === false)).toHaveLength(12);
    const t = proposalTotals(snap, []);
    expect(t).toMatchObject({ subtotal: 25387.96, taxable: 12902.96, tax: 1145.14, total: 26533.1 });
  });

  it("sends labor to Billdu without tax, and splits a deposit by tax", () => {
    const items = linesToItems(est.lines, 8.875);
    expect(items.filter((i) => i.tax === 0)).toHaveLength(12);
    expect(items.filter((i) => i.tax === 8.875)).toHaveLength(20);
    const dep = linesToItems(est.lines, 8.875, { depositPct: 50 });
    expect(dep.map((i) => [i.price, i.tax])).toEqual([[6451.48, 8.875], [6242.5, 0]]);
  });

  it("shows the taxed amount and the split in the spreadsheet", () => {
    const csv = estimateCsv(est);
    expect(csv).toContain("Material,,,,12902.96");
    expect(csv).toContain("Labor,,,,12485");
    expect(csv).toContain("Tax (on 12902.96),,,,1145.14");
  });
});

describe("a line's own tax choice", () => {
  const t = takeoff({ counts: { "cam-indoor": 2 } });
  const catalog = seedCatalog().map((d) => (d.id === "cam-indoor" ? { ...d, unitPrice: 100, laborPrice: 50 } : d));
  const separate = pricing({ laborMode: "separate" });

  it("changes nothing when no line or setting says otherwise", () => {
    const est = buildEstimate(t, catalog, separate);
    expect(est.taxableSubtotal).toBe(est.subtotal);
    expect(est.tax).toBe(money((est.subtotal * 8.875) / 100));
    expect(est.materialSubtotal).toBe(200);
    expect(est.laborSubtotal).toBe(100);
  });

  it("wins over the labor setting both ways", () => {
    const off = buildEstimate(t, catalog, { ...separate, taxLabor: false }, [line("o1", "labor:cam-indoor", { taxable: true })]);
    expect(off.taxableSubtotal).toBe(300);
    const untaxedDevice = buildEstimate(t, catalog, separate, [line("o1", "dev:cam-indoor", { taxable: false })]);
    expect(untaxedDevice.taxableSubtotal).toBe(100);
    expect(untaxedDevice.tax).toBe(8.88);
    const row = untaxedDevice.lines.find((l) => l.key === "dev:cam-indoor")!;
    expect(row).toMatchObject({ taxable: false, taxSet: true, overridden: false, unitPrice: 100 });
  });

  it("keeps combined (installed) device lines in Material", () => {
    const est = buildEstimate(t, catalog, pricing({ laborMode: "combined", taxLabor: false }));
    expect(est.laborSubtotal).toBe(0);
    expect(est.materialSubtotal).toBe(300);
    expect(est.taxableSubtotal).toBe(300);
  });

  it("combined labor is taxed with the material, even labor lines set untaxed while separate", () => {
    const pinned = ownerLines().map((o) => (o.labor ? { ...o, taxable: false } : o));
    const combined = buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "combined" }), pinned);
    expect(combined.taxableSubtotal).toBe(25387.96);
    expect(combined.lines.some((l) => l.taxSet)).toBe(false);
    expect(buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "combined", taxLabor: false }), ownerLines()).taxableSubtotal).toBe(25387.96);
    expect(buildEstimate(takeoff({}), seedCatalog(), pricing({ laborMode: "separate" }), pinned).total).toBe(26533.1);
  });

  it("leaves optional lines that aren't included out of the taxed amount", () => {
    const est = buildEstimate(takeoff({ counts: { "cam-indoor": 2 }, tentative: { "cam-indoor": 1 } }), catalog, separate);
    expect(est.taxableSubtotal).toBe(est.subtotal);
    expect(est.optionalTotal).toBe(150);
  });
});

describe("company setting and sync", () => {
  it("reads 'Charge sales tax on labor' from the company's pricing section (absent = on)", () => {
    expect(applyPricingSection(DEFAULT_SETTINGS.pricing, { taxLabor: false }).taxLabor).toBe(false);
    expect(applyPricingSection({ ...DEFAULT_SETTINGS.pricing, taxLabor: false }, { taxPct: 5 }).taxLabor).toBeUndefined();
  });

  it("syncs taxable and labor, never inventing a value", () => {
    expect(TABLES.estimateLines.columns).toMatchObject({ taxable: "taxable", labor: "labor" });
    const unset = toRemote("estimateLines", { ...line("x", "custom:a", {}) });
    expect(unset.taxable).toBeNull();
    expect(unset.labor).toBeNull();
    const set = toRemote("estimateLines", { ...line("x", "custom:a", { taxable: false, labor: true }) });
    expect(set).toMatchObject({ taxable: false, labor: true });
    expect(toLocal("estimateLines", { ...set })).toMatchObject({ taxable: false, labor: true });
    expect("taxable" in toLocal("estimateLines", { ...unset })).toBe(false);
  });
});

describe("the iPad app matches", () => {
  const ios = (p: string) => readFileSync(path.resolve(__dirname, "../ios", p), "utf8");
  it("syncs the same estimate_lines columns", () => {
    expect(ios("PinPlanCore/Sources/PinPlanCore/Sync.swift")).toContain('("taxable", "taxable"), ("labor", "labor")');
  });
  it("translates the new words into all seven languages", () => {
    const strings = JSON.parse(ios("PinPlan/Localizable.xcstrings")).strings as Record<string, { localizations?: Record<string, unknown> }>;
    for (const k of ["Charge sales tax on labor", "Material", "Labor", "Taxed", "Not taxed", "Custom labor line", "Tax %@%% on %@", " · not taxed"])
      expect(Object.keys(strings[k]?.localizations ?? {}).sort(), k).toEqual(["es", "pl", "pt-BR", "ru", "uk", "vi", "zh-Hans"]);
  });
});
