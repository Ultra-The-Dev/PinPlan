// Invoices and quotes split by category (Security, Surveillance, Network, Smart home, Pre-wire & cabling, Labor), each
// section with its own subtotal, and the usual totals at the bottom. Documents stored before the option keep their look.
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { categorySection, groupLinesByCategory, isSurveillanceDevice, LABOR_SECTION, PREWIRE_SECTION, quoteFromEstimate, quoteFromProposal, quoteLinesFromEstimate, SURVEILLANCE_SECTION } from "@/lib/docFromEstimate";
import {
  buildDocSnapshot,
  docRows,
  documentTotals,
  invoiceFromChanges,
  invoiceFromQuote,
  moveSection,
  moveToSection,
  newDocument,
  normalizeDocSettings,
  snapshotHash,
  subtotalLabel,
  withTotals,
} from "@/lib/documents";
import { buildEstimate, money, type ComputedLine, type Estimate } from "@/lib/estimate";
import { computeTakeoff } from "@/lib/takeoff";
import { buildSampleJob } from "./fixtures/sampleJob";
import type { DocLine, Project, SalesDoc } from "@/lib/types";
import issuedDocs from "./fixtures/issuedMoneyDocs.json";

const NOW = "2026-12-10T15:00:00.000Z";
const DAY = "2026-12-10";
const S = normalizeDocSettings({ taxes: [{ id: "st", name: "Sales tax", rate: 8.875, default: true }] });
const project: Project = { id: "p1", clientName: "Sample Client", clientEmail: "client@example.com", clientPhone: "", address: "1 Sample Rd", status: "approved", billduDocs: [], createdAt: NOW, updatedAt: NOW };
const catalog = seedCatalog();

const L = (key: string, group: ComputedLine["group"], qty: number, unitPrice: number, description: string, deviceTypeId?: string, optional = false): ComputedLine => ({
  key,
  description,
  qty,
  unit: group === "wire" || key.startsWith("labor:wire:") ? "ft" : "each",
  unitPrice,
  total: money(qty * unitPrice),
  optional,
  included: !optional,
  group,
  deviceTypeId,
  overridden: false,
  labor: group === "labor",
  taxable: true,
  taxSet: false,
});

// A job priced with separate labor and a cable product (so pulling cable has its own labor line).
const lines: ComputedLine[] = [
  L("dev:door-contact", "devices", 12, 45, "Door contact", "door-contact"),
  L("dev:motion", "devices", 4, 89.5, "Motion detector", "motion"),
  L("dev:alarm-keypad", "devices", 1, 210, "Alarm keypad", "alarm-keypad"),
  L("dev:cam-outdoor", "devices", 6, 249.99, "Outdoor camera", "cam-outdoor"),
  L("dev:cam-indoor", "devices", 2, 179, "Indoor camera", "cam-indoor"),
  L("opt:cam-indoor", "devices", 1, 179, "Indoor camera (optional — marked ?)", "cam-indoor", true),
  L("dev:wap", "devices", 3, 199, "Wi-Fi access point", "wap"),
  L("dev:net-switch", "devices", 1, 449, "Network switch", "net-switch"),
  L("dev:sh", "devices", 9, 65, "Smart-home control point", "sh"),
  L("wire:Cat6", "wire", 1180, 0.42, "Cat6 — Sample Cat6 (home runs: 22)"),
  L("labor:wire:Cat6", "labor", 1180, 0.35, "Labor — pull Cat6"),
  L("labor:cam-outdoor", "labor", 6, 95, "Labor — Outdoor camera", "cam-outdoor"),
  L("labor:door-contact", "labor", 12, 35, "Labor — Door contact", "door-contact"),
  L("custom:a1@cam-indoor+cam-outdoor", "custom", 8, 180, "Prewire Cat6 to each camera location"),
  L("custom:a2", "custom", 1, 150, "Trip / service charge"),
];
const counted = lines.filter((l) => l.included);
const subtotal = money(counted.reduce((s, l) => s + l.total, 0));
const est: Estimate = { lines, subtotal, materialSubtotal: subtotal, laborSubtotal: 0, taxableSubtotal: subtotal, tax: 0, total: subtotal, optionalTotal: 179 };
const job = { project, sheets: [], markers: [], runs: [], closets: [], catalog, products: [] };
const opts = { grouping: "category" as const, details: false, detail: "lines" as const, includeOptional: true };

const headings = (ls: DocLine[]) => ls.filter((l) => l.kind === "section").map((l) => l.description);
const linesUnder = (ls: DocLine[], title: string) => {
  const i = ls.findIndex((l) => l.kind === "section" && l.description === title);
  const next = ls.findIndex((l, k) => k > i && l.kind === "section");
  return ls.slice(i + 1, next < 0 ? undefined : next);
};

describe("category sections on documents", () => {
  const doc = quoteLinesFromEstimate(est, job, opts, S);

  it("cameras under Surveillance, alarm devices under Security, then Network, Smart home, Pre-wire & cabling, Labor", () => {
    const smart = catalog.find((d) => d.id === "sh");
    expect(smart?.category).toBe("smarthome");
    expect(headings(doc)).toEqual(["Security", "Surveillance", "Network", "Smart home", "Pre-wire & cabling", "Labor", "Additional items"]);
    expect(linesUnder(doc, "Security").map((l) => l.key)).toEqual(["dev:door-contact", "dev:motion", "dev:alarm-keypad"]);
    expect(linesUnder(doc, SURVEILLANCE_SECTION).map((l) => l.key)).toEqual(["dev:cam-outdoor", "dev:cam-indoor", "opt:cam-indoor"]);
  });

  it("cable, the labor to pull it and prewire charges are one Pre-wire & cabling section; device labor stays under Labor", () => {
    expect(linesUnder(doc, PREWIRE_SECTION).map((l) => l.key)).toEqual(["wire:Cat6", "labor:wire:Cat6", "custom:a1@cam-indoor+cam-outdoor"]);
    expect(linesUnder(doc, LABOR_SECTION).map((l) => l.key)).toEqual(["labor:cam-outdoor", "labor:door-contact"]);
    expect(linesUnder(doc, "Additional items").map((l) => l.key)).toEqual(["custom:a2"]);
  });

  it("default pricing (labor combined into each device): no Labor section; the sample job's sections", () => {
    const data = buildSampleJob();
    const priced = catalog.map((d) => ({ ...d, unitPrice: d.unitPrice || 100, laborPrice: 50 }));
    const pricing = { ...DEFAULT_SETTINGS.pricing, wirePrices: { ...DEFAULT_SETTINGS.pricing.wirePrices, Cat6: 0.5 } };
    expect(pricing.laborMode).toBe("combined");
    const e = buildEstimate(computeTakeoff(data), priced, pricing, []);
    const j = { ...job, sheets: data.sheets, markers: data.markers, runs: data.runs, closets: data.closets, catalog: priced };
    const hs = headings(quoteLinesFromEstimate(e, j, opts, S));
    expect(hs).not.toContain(LABOR_SECTION);
    // The sample job has cameras but no alarm devices: Surveillance comes first, then Network, Audio…
    expect(hs.slice(0, 2)).toEqual([SURVEILLANCE_SECTION, "Network"]);
    // Separate labor: device labor gets its own Labor section.
    const sep = buildEstimate(computeTakeoff(data), priced, { ...pricing, laborMode: "separate" }, []);
    expect(headings(quoteLinesFromEstimate(sep, j, opts, S)).at(-1)).toBe(LABOR_SECTION);
  });

  it("which devices count as surveillance", () => {
    const ids = catalog.filter(isSurveillanceDevice).map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(["cam-indoor", "cam-outdoor", "vs"]));
    for (const id of ["door-contact", "window-contact", "glass-break", "motion", "siren", "alarm-keypad"]) expect(ids).not.toContain(id);
    // A company's own security types: a recorder is surveillance, a smoke detector isn't.
    expect(isSurveillanceDevice({ id: "x1", name: "NVR 16-channel", category: "security" })).toBe(true);
    expect(isSurveillanceDevice({ id: "x2", name: "PTZ dome", category: "security" })).toBe(true);
    expect(isSurveillanceDevice({ id: "x3", name: "Smoke detector", category: "security" })).toBe(false);
    expect(isSurveillanceDevice({ id: "x4", name: "Video doorbell", category: "security" })).toBe(true);
    expect(isSurveillanceDevice({ id: "x5", name: "NVR", category: "network" })).toBe(true);
    expect(isSurveillanceDevice({ id: "tv", name: "TV location", category: "video" })).toBe(false);
    expect(isSurveillanceDevice({ id: "x6", name: "Camera", category: "smarthome" })).toBe(false);
    expect(categorySection({ key: "dev:x", group: "devices", description: "", deviceTypeId: "nope" }, new Map())).toBe("Equipment");
  });

  it("charges: prewire anywhere in the name → Pre-wire & cabling, labor → Labor, the rest → Additional items", () => {
    const c = (description: string) => categorySection({ key: "custom:z", group: "custom", description }, new Map());
    expect(["Cat6 pre-wire to TVs", "Prewire 16/4 to each speaker", "Pre-wiring, attic"].map(c)).toEqual([PREWIRE_SECTION, PREWIRE_SECTION, PREWIRE_SECTION]);
    expect(["Additional labor", "Labour — trim out"].map(c)).toEqual([LABOR_SECTION, LABOR_SECTION]);
    expect(["Programming and system setup", "Permit and filing", "Laboratory fee"].map(c)).toEqual(["Additional items", "Additional items", "Additional items"]);
  });
});

describe("section subtotals", () => {
  const base = newDocument({ id: "q1", kind: "quote", project, settings: S, now: NOW, day: DAY });
  const quote = { ...quoteFromEstimate(base, est, job, opts, S), status: "accepted" as const };

  it("new documents have them on; the quote's total is the pricing's", () => {
    expect(base.options?.sectionSubtotals).toBe(true);
    expect(newDocument({ id: "i0", kind: "invoice", project, settings: S, now: NOW, day: DAY }).options?.sectionSubtotals).toBe(true);
    expect(quote.options?.sectionSubtotals).toBe(true);
    expect(quote.subtotal).toBe(est.subtotal);
  });

  it("an itemized invoice: a subtotal row after each section; they add up to the Subtotal; optional lines left out", () => {
    const inv = invoiceFromQuote(quote, { mode: "full" }, { id: "i1", now: NOW, day: DAY, settings: S });
    expect(inv.options?.sectionSubtotals).toBe(true);
    const snap = buildDocSnapshot(inv, { settings: S, business: DEFAULT_SETTINGS.business, now: NOW });
    expect(snap.sectionSubtotals).toBe(true);
    const rows = docRows(snap.lines.filter((l) => !l.optional), true);
    const subs = rows.filter((r) => r.type === "subtotal");
    expect(subs.map((r) => (r.type === "subtotal" ? subtotalLabel(r.title) : ""))).toEqual([
      "Security subtotal",
      "Surveillance subtotal",
      "Network subtotal",
      "Smart home subtotal",
      "Pre-wire & cabling subtotal",
      "Labor subtotal",
      "Additional items subtotal",
    ]);
    const amount = (title: string) => subs.flatMap((r) => (r.type === "subtotal" && r.title === title ? [r.total] : []))[0];
    expect(amount("Security")).toBe(money(12 * 45 + 4 * 89.5 + 210));
    expect(amount("Surveillance")).toBe(money(6 * 249.99 + 2 * 179)); // the optional camera isn't counted
    expect(amount("Pre-wire & cabling")).toBe(money(1180 * 0.42 + 1180 * 0.35 + 8 * 180));
    expect(amount("Labor")).toBe(money(6 * 95 + 12 * 35));
    // Each subtotal row comes right after its section's last line, before the next heading.
    const i = rows.findIndex((r) => r.type === "subtotal" && r.title === "Security");
    expect(rows[i - 1]).toMatchObject({ type: "line", line: { key: "dev:alarm-keypad" } });
    expect(rows[i + 1]).toMatchObject({ type: "line", line: { kind: "section", description: "Surveillance" } });
    const t = documentTotals(inv);
    expect(money(subs.reduce((s, r) => s + (r.type === "subtotal" ? r.total : 0), 0))).toBe(t.subtotal);
    expect(t.subtotal).toBe(est.subtotal);
    expect(t.total).toBe(money(t.subtotal + t.taxTotal));
  });

  it("subtotals + lines above the first heading = Subtotal, with line discounts and optional lines", () => {
    let k = 0;
    const it_ = (qty: number, unitPrice: number, extra: Partial<DocLine> = {}): DocLine => ({ id: `l${++k}`, kind: "item", description: "x", qty, unitPrice, taxable: true, ...extra });
    const head = (d: string): DocLine => ({ id: `h${++k}`, kind: "section", description: d, qty: 0, unitPrice: 0, taxable: false });
    const ls = [it_(1, 99.99), head("Security"), it_(3, 33.333, { discount: { type: "pct", value: 7.5 } }), it_(1, 50, { optional: true }), head("Empty"), head("Labor"), it_(2.5, 85, { discount: { type: "fixed", value: 10 } })];
    const d = withTotals({ ...newDocument({ id: "m1", kind: "invoice", project, settings: S, now: NOW, day: DAY }), lines: ls, discount: { type: "pct", value: 5 } });
    const rows = docRows(ls, true);
    const subs = rows.flatMap((r) => (r.type === "subtotal" ? [r] : []));
    expect(subs.map((r) => r.title)).toEqual(["Security", "Labor"]); // no row for the empty section or the top lines
    const top = documentTotals(d).sections.find((s) => s.id === null)?.total ?? 0;
    expect(money(top + subs.reduce((s, r) => s + r.total, 0))).toBe(d.subtotal);
    expect(subs.map((r) => r.total)).toEqual(documentTotals(d).sections.filter((s) => s.id && s.total).map((s) => s.total));
  });

  it("no subtotal rows when off, or when only one section has counted lines", () => {
    const one = [{ id: "h", kind: "section" as const, description: "Security", qty: 0, unitPrice: 0, taxable: false }, { id: "a", kind: "item" as const, description: "a", qty: 1, unitPrice: 5, taxable: true }];
    expect(docRows(one, true).every((r) => r.type === "line")).toBe(true);
    expect(docRows(quote.lines, false).every((r) => r.type === "line")).toBe(true);
  });

  it("deposit invoices are one line (no sections); a quote with it off gives an invoice with it off", () => {
    const dep = invoiceFromQuote(quote, { mode: "deposit", pct: 50 }, { id: "i2", now: NOW, day: DAY, settings: S });
    expect(dep.lines).toHaveLength(1);
    expect(docRows(dep.lines, true).every((r) => r.type === "line")).toBe(true);
    const off = { ...quote, options: { ...quote.options, sectionSubtotals: false } };
    expect(invoiceFromQuote(off, { mode: "full" }, { id: "i3", now: NOW, day: DAY, settings: S }).options?.sectionSubtotals).toBe(false);
    // An older quote (no option stored) still gives a new invoice with subtotals.
    const old = { ...quote, options: { detail: "lines" as const } };
    expect(invoiceFromQuote(old, { mode: "final" }, { id: "i4", now: NOW, day: DAY, settings: S, prior: [] }).options?.sectionSubtotals).toBe(true);
  });

  it("change-order invoices: one section per change order, with subtotals", () => {
    const co = (id: string, code: string, price: number) => ({ id, code, title: "Extra", lines: [{ description: "Extra camera", qty: 1, unit: "each", unitPrice: price, taxable: true }], taxPct: 0, total: price });
    const inv = invoiceFromChanges([co("c1", "CO-001", 300), co("c2", "CO-002", 125.5)], { id: "i5", now: NOW, day: DAY, settings: S, project });
    expect(inv.options?.sectionSubtotals).toBe(true);
    expect(docRows(inv.lines, true).flatMap((r) => (r.type === "subtotal" ? [[r.title, r.total]] : []))).toEqual([
      ["CO-001 — Extra", 300],
      ["CO-002 — Extra", 125.5],
    ]);
  });
});

describe("documents stored before the option keep their look", () => {
  type Fixture = Partial<SalesDoc> & { total: number; taxTotal: number; taxAmounts?: number[] };
  const fx = issuedDocs as unknown as Record<string, Fixture>;
  for (const [name, f] of Object.entries(fx)) {
    it(`${name}: no subtotal rows, same snapshot hash as before the option existed`, () => {
      const rest: Partial<SalesDoc> & { taxAmounts?: number[] } = { ...f };
      delete rest.total;
      delete rest.taxTotal;
      delete rest.taxAmounts;
      const stored = { ...newDocument({ id: `old-${name}`, kind: "invoice", project, settings: S, now: NOW, day: DAY }), ...rest, options: f.options ?? {} } as SalesDoc;
      expect(stored.options?.sectionSubtotals).toBeUndefined();
      const snap = buildDocSnapshot(stored, { settings: S, business: DEFAULT_SETTINGS.business, now: NOW });
      expect("sectionSubtotals" in snap).toBe(false);
      expect(withTotals(stored).total).toBe(f.total);
      // Not even as false: the snapshot JSON, and so the published link's hash (snapshotHash), is what it was.
      expect(JSON.stringify(snap)).not.toContain("sectionSubtotals");
      expect(snapshotHash(snap)).toBe(snapshotHash(JSON.parse(JSON.stringify(snap))));
    });
  }
});

describe("editor: move lines between sections", () => {
  const h = (id: string): DocLine => ({ id, kind: "section", description: id, qty: 0, unitPrice: 0, taxable: false });
  const i = (id: string): DocLine => ({ id, kind: "item", description: id, qty: 1, unitPrice: 1, taxable: true });
  const ids = (ls: DocLine[]) => ls.map((l) => l.id).join(" ");
  const ls = [i("top"), h("Security"), i("contact"), i("camera"), h("Network"), i("wap"), h("Labor"), i("lab")];

  it("a line moves to the end of another section, or to the top", () => {
    expect(ids(moveToSection(ls, 3, "Network"))).toBe("top Security contact Network wap camera Labor lab");
    expect(ids(moveToSection(ls, 7, null))).toBe("top lab Security contact camera Network wap Labor");
    expect(moveToSection(ls, 1, "Network")).toBe(ls); // headings aren't moved this way
  });

  it("a heading moves with its lines, past the whole next or previous section", () => {
    expect(ids(moveSection(ls, 4, -1))).toBe("top Network wap Security contact camera Labor lab");
    expect(ids(moveSection(ls, 1, 1))).toBe("top Network wap Security contact camera Labor lab");
    expect(moveSection(ls, 1, -1)).toBe(ls); // never above the lines on top
    expect(moveSection(ls, 6, 1)).toBe(ls);
  });

  it("a renamed section heading is what the subtotal row says", () => {
    const renamed = ls.map((l) => (l.id === "Network" ? { ...l, description: "Networking" } : l));
    expect(docRows(renamed, true).some((r) => r.type === "subtotal" && subtotalLabel(r.title) === "Networking subtotal")).toBe(true);
  });
});

describe("approved proposal → quote, sectioned by category with the job's catalog", () => {
  const snapLines = lines.map((l) => ({ key: l.key, description: l.description, qty: l.qty, unit: l.unit, unitPrice: l.unitPrice, total: l.total, group: l.group, optional: l.optional, included: false }));
  const row = {
    id: "prop1",
    snapshot: { version: 1, title: "Quote", message: "", createdAt: NOW, lines: snapLines, taxPct: 8.875, depositPct: 0, detail: "lines", validUntil: null, terms: "" },
    client_name: "Sample Client",
    signature: null,
    chosen_options: [],
    accepted_total: null,
    client_note: null,
    responded_at: NOW,
  } as unknown as Parameters<typeof quoteFromProposal>[1];
  const base = newDocument({ id: "pq", kind: "quote", project, settings: S, now: NOW, day: DAY });

  it("with the catalog: Security, Surveillance… sections and the same totals as without", () => {
    const by = quoteFromProposal(base, row, { types: catalog, products: [] });
    const plain = quoteFromProposal(base, row);
    expect(headings(by.lines)).toEqual(["Security", "Surveillance", "Network", "Smart home", "Pre-wire & cabling", "Labor", "Additional items"]);
    expect(headings(plain.lines)).toEqual(["Equipment", "Wiring", "Labor", "Additional work"]);
    expect([by.subtotal, by.total]).toEqual([plain.subtotal, plain.total]);
    expect(by.options?.sectionSubtotals).toBe(true);
  });

  it("a proposal approved with section prices only keeps the sections the client saw", () => {
    const sec = { ...row, snapshot: { ...row.snapshot, detail: "sections" } } as typeof row;
    expect(headings(quoteFromProposal(base, sec, { types: catalog, products: [] }).lines)).toEqual(["Equipment", "Wiring", "Labor", "Additional work"]);
  });
});

describe("Group by category (documents typed by hand)", () => {
  let k = 0;
  const item = (description: string, extra: Partial<DocLine> = {}): DocLine => ({ id: `g${++k}`, kind: "item", description, qty: 1, unitPrice: 10 + k, taxable: true, ...extra });
  const head = (description: string): DocLine => ({ id: `gh${++k}`, kind: "section", description, qty: 0, unitPrice: 0, taxable: false });
  const products = [{ id: "pr1", deviceTypeId: "wap", brand: "Sample", model: "AP Pro", sku: "AP-PRO", unitPrice: 1, laborPrice: 0, updatedAt: NOW }];

  it("sorts typed lines into the category sections, by catalog name, SKU and words; totals unchanged", () => {
    const ls = [
      item("Outdoor camera, 4K turret"),
      item("Additional labor"),
      item("Door contact"),
      item("Access point", { sku: "ap-pro" }),
      item("Cat6 home run to office"),
      item("Smart-home control point"),
      item("Permit and filing"),
      item("Prewire speakers"),
      item("Labor — pull Cat6"),
      item("4K camera, doorbell side"),
    ];
    const out = groupLinesByCategory(ls, catalog, products);
    expect(headings(out)).toEqual(["Security", "Surveillance", "Network", "Smart home", "Pre-wire & cabling", "Labor", "Additional items"]);
    const under = (t: string) => linesUnder(out, t).map((l) => l.description);
    expect(under("Surveillance")).toEqual(["Outdoor camera, 4K turret", "4K camera, doorbell side"]);
    expect(under("Network")).toEqual(["Access point"]);
    expect(under("Pre-wire & cabling")).toEqual(["Cat6 home run to office", "Prewire speakers", "Labor — pull Cat6"]);
    expect(under("Labor")).toEqual(["Additional labor"]);
    expect(under("Additional items")).toEqual(["Permit and filing"]);
    const d = (lines: DocLine[]) => withTotals({ ...newDocument({ id: "gx", kind: "invoice", project, settings: S, now: NOW, day: DAY }), lines, discount: { type: "pct", value: 3 } });
    expect(d(out).total).toBe(d(ls).total);
  });

  it("keeps renamed headings (Networking, Cameras, old Cabling) and unmatched lines under their heading", () => {
    const net = head("Networking");
    const ls = [head("Misc"), item("Programming"), net, item("Wi-Fi access point"), head("Cameras"), item("Indoor camera"), head("Cabling"), item("Cat6 cable"), item("Network switch")];
    const out = groupLinesByCategory(ls, catalog, []);
    expect(headings(out)).toEqual(["Cameras", "Networking", "Cabling", "Misc"]);
    expect(out.find((l) => l.description === "Networking")?.id).toBe(net.id);
    expect(linesUnder(out, "Networking").map((l) => l.description)).toEqual(["Wi-Fi access point", "Network switch"]);
    expect(linesUnder(out, "Misc").map((l) => l.description)).toEqual(["Programming"]);
  });

  it("lines from the pricing go by their key; grouping again changes nothing", () => {
    const q = quoteLinesFromEstimate(est, job, { ...opts, grouping: "flat" }, S);
    const out = groupLinesByCategory(q, catalog, []);
    expect(headings(out)).toEqual(headings(quoteLinesFromEstimate(est, job, opts, S)));
    expect(groupLinesByCategory(out, catalog, []).map((l) => l.id)).toEqual(out.map((l) => l.id));
  });
});
