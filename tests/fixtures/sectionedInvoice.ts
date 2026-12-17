// A low-voltage job priced with separate labor, made into a quote from the pricing (grouped by category) and then a
// full invoice: Security, Surveillance, Network, Smart home, Pre-wire & cabling, Labor. Made-up names and prices.
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { quoteFromEstimate } from "@/lib/docFromEstimate";
import { buildDocSnapshot, invoiceFromQuote, newDocument, normalizeDocSettings, type DocSnapshot } from "@/lib/documents";
import { money, type ComputedLine, type Estimate } from "@/lib/estimate";
import type { BusinessSettings, Project, SalesDoc } from "@/lib/types";

export const NOW = "2026-12-10T15:00:00.000Z";
export const DAY = "2026-12-10";
export const SETTINGS = normalizeDocSettings({ taxes: [{ id: "st", name: "Sales tax", rate: 8.875, default: true }], payment: { instructions: "", bank: "", zelle: "", checkPayable: "Sample Low Voltage Co.", payUrl: "" } });
export const BUSINESS: BusinessSettings = { ...DEFAULT_SETTINGS.business, name: "Sample Low Voltage Co.", address: "100 Example Ave, Springfield", phone: "555-0100", email: "office@example.com", website: "" };
export const PROJECT: Project = { id: "p-demo", clientName: "Sample Client", clientEmail: "client@example.com", clientPhone: "555-0101", address: "12 Sample Ridge Rd", status: "approved", billduDocs: [], createdAt: NOW, updatedAt: NOW };

export const L = (key: string, group: ComputedLine["group"], qty: number, unitPrice: number, description: string, deviceTypeId?: string, optional = false): ComputedLine => ({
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

export const ESTIMATE_LINES: ComputedLine[] = [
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

export function estimate(): Estimate {
  const subtotal = money(ESTIMATE_LINES.filter((l) => l.included).reduce((s, l) => s + l.total, 0));
  return { lines: ESTIMATE_LINES, subtotal, materialSubtotal: subtotal, laborSubtotal: 0, taxableSubtotal: subtotal, tax: 0, total: subtotal, optionalTotal: 179 };
}

export const JOB = { project: PROJECT, sheets: [], markers: [], runs: [], closets: [], catalog: seedCatalog(), products: [] };

/** The quote from the pricing (category sections) and the full invoice made from it, numbered as if issued. */
export function sectionedInvoice(): { quote: SalesDoc; invoice: SalesDoc; snapshot: DocSnapshot } {
  const base = newDocument({ id: "q-demo", kind: "quote", project: PROJECT, settings: SETTINGS, now: NOW, day: DAY });
  const quote = { ...quoteFromEstimate(base, estimate(), JOB, { grouping: "category", details: false, detail: "lines", includeOptional: true }, SETTINGS), status: "accepted" as const, number: "Q-0042" };
  const invoice = { ...invoiceFromQuote(quote, { mode: "full" }, { id: "i-demo", now: NOW, day: DAY, settings: SETTINGS }), number: "INV-2026-0107", status: "sent" as const };
  const snapshot = buildDocSnapshot(invoice, { settings: SETTINGS, business: BUSINESS, now: NOW });
  return { quote, invoice, snapshot };
}
