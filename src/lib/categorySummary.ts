// "By category" on client pages and PDFs: right above the grand total, what each part of the job comes to (cameras,
// network, audio, central vac…), material and labor together, before tax. Owners asked for it so a bigger job reads
// clearly. Pure: the proposal snapshot stores each line's category (buildSnapshot), quotes use their section headings.
import { CATEGORIES } from "./catalog";
import type { DocSnapshot } from "./documents";
import { money, type ComputedLine } from "./estimate";
import type { DeviceType } from "./types";

export interface CategorizedLine {
  description: string;
  /** Known category name (catalog category for device lines, or the quote section the line sits in). */
  category?: string | null;
  total: number;
}

/**
 * The category a line belongs to when nothing else says: the words before a colon ("Ring cameras: Outdoor cam",
 * "Ring cameras (labor): Install" → "Ring cameras"), else null. Labor / installation suffixes are dropped so material
 * and labor of one category add up together.
 */
export function categoryFromText(description: string): string | null {
  const i = description.indexOf(":");
  if (i <= 0 || i > 60) return null;
  const head = description
    .slice(0, i)
    .replace(/\s*[(\[]\s*(labor|labour|install(ation)?)\s*[)\]]\s*$/i, "")
    .replace(/\s*[—–-]\s*(labor|labour|install(ation)?)\s*$/i, "")
    .trim();
  return head.length >= 2 ? head : null;
}

/**
 * Totals per category, in the order each first appears. Lines with no category go to `other`. Empty (nothing to show)
 * unless there are at least two categories: one category would only repeat the subtotal.
 */
export function categoryTotals(lines: CategorizedLine[], other = "Other"): { name: string; total: number }[] {
  const out = new Map<string, { name: string; total: number }>();
  for (const l of lines) {
    const name = (l.category?.trim() || categoryFromText(l.description) || other).trim();
    const k = name.toLowerCase();
    const cur = out.get(k) ?? { name, total: 0 };
    cur.total = money(cur.total + l.total);
    out.set(k, cur);
  }
  const rows = [...out.values()].filter((r) => r.total !== 0);
  return rows.length >= 2 ? rows : [];
}

/**
 * The category a priced estimate line is summed under on a proposal: the device's catalog category for its material
 * and its labor alike, cable and cable-pulling under Pre-wire & cabling, added charges by the words before a colon.
 */
export function estimateLineCategory(l: Pick<ComputedLine, "key" | "group" | "description" | "deviceTypeId" | "labor">, catalog: Pick<DeviceType, "id" | "category">[]): string {
  if (l.group === "wire" || l.key.startsWith("labor:wire:") || l.key.startsWith("optlabor:wire:")) return "Pre-wire & cabling";
  if (l.group === "infrastructure") return "Infrastructure";
  const type = l.deviceTypeId ? catalog.find((d) => d.id === l.deviceTypeId) : undefined;
  const cat = type?.category ?? (l.group === "lighting" ? "lighting" : undefined);
  const name = CATEGORIES.find((c) => c.id === cat)?.name;
  if (name) return name;
  if (l.group === "labor") return "Labor";
  return categoryFromText(l.description) ?? (l.labor ? "Labor" : "Additional items");
}

/** Proposal (/p): the lines that count (optional ones only when chosen), by the category stored on each line. Empty
 *  for proposals sent before lines carried a category. */
export function proposalCategoryTotals(lines: (CategorizedLine & { key: string; optional: boolean })[], chosen: string[]) {
  if (!lines.some((l) => l.category)) return [];
  const set = new Set(chosen);
  return categoryTotals(lines.filter((l) => !l.optional || set.has(l.key)), "Additional items");
}

/** Quote / invoice (/d and its PDF): the section headings' totals, else categories read from the line text. Nothing
 *  when the document already shows one price per section. */
export function docCategoryTotals(snap: Pick<DocSnapshot, "sections" | "detail" | "lines">) {
  if (snap.detail === "sections") return [];
  const titled = snap.sections.filter((s) => s.id !== null && s.title.trim());
  if (titled.length >= 2) {
    const rows = snap.sections.map((s) => ({ description: "", category: s.id === null ? "Other items" : s.title, total: s.total }));
    return categoryTotals(rows, "Other items");
  }
  const items = snap.lines.filter((l) => (l.kind ?? "item") === "item" && !l.optional);
  return categoryTotals(items.map((l) => ({ description: l.description, total: l.net })), "Other items");
}
