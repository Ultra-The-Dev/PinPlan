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

/** Cameras, recorders and camera displays: their own section, apart from the alarm devices under Security. */
export const SURVEILLANCE_SECTION = "Surveillance";

/**
 * Cameras and what records or shows them (the seed's cameras and camera display; a company's own NVR, PTZ or video
 * doorbell filed under Security, Network or Video). The catalog keeps them in their category.
 */
const CAMERA_IDS = new Set(["cam-indoor", "cam-outdoor", "vs"]);
export const CAMERA_WORDS = /\b(cameras?|cams?|nvr|dvr|ptz|cctv|surveillance|video doorbells?|doorbell cam(era)?s?)\b/i;
const CAMERA_CATEGORIES = new Set(["security", "network", "video"]);
export function isSurveillanceDevice(d: Pick<DeviceType, "id" | "name" | "category"> & Partial<Pick<DeviceType, "abbrev">>): boolean {
  if (CAMERA_IDS.has(d.id)) return true;
  return CAMERA_CATEGORIES.has(d.category) && (CAMERA_WORDS.test(d.name) || CAMERA_WORDS.test(d.abbrev ?? ""));
}

/**
 * The category a priced estimate line is summed under on a proposal: the device's catalog category for its material
 * and its labor alike (cameras and recorders as Surveillance, apart from the alarm), cable and cable-pulling under Pre-wire & cabling, added charges by the words before a colon.
 */
export function estimateLineCategory(l: Pick<ComputedLine, "key" | "group" | "description" | "deviceTypeId" | "labor">, catalog: (Pick<DeviceType, "id" | "name" | "category"> & Partial<Pick<DeviceType, "abbrev">>)[]): string {
  if (l.group === "wire" || l.key.startsWith("labor:wire:") || l.key.startsWith("optlabor:wire:")) return "Pre-wire & cabling";
  if (l.group === "infrastructure") return "Infrastructure";
  const type = l.deviceTypeId ? catalog.find((d) => d.id === l.deviceTypeId) : undefined;
  if (type && isSurveillanceDevice(type)) return SURVEILLANCE_SECTION;
  const cat = type?.category ?? (l.group === "lighting" ? "lighting" : undefined);
  const name = CATEGORIES.find((c) => c.id === cat)?.name;
  if (name) return name;
  if (l.group === "labor") return "Labor";
  return categoryFromText(l.description) ?? (/\bpre-?\s?wir(e|ed|ing)\b/i.test(l.description) ? "Pre-wire & cabling" : l.labor || /\blabou?r\b/i.test(l.description) ? "Labor" : "Additional items");
}

/** Proposal (/p): the lines that count (optional ones only when chosen), by the category stored on each line. Empty
 *  for proposals sent before lines carried a category. */
export function proposalCategoryTotals(lines: (CategorizedLine & { key: string; optional: boolean })[], chosen: string[]) {
  if (!lines.some((l) => l.category)) return [];
  const set = new Set(chosen);
  return categoryTotals(lines.filter((l) => !l.optional || set.has(l.key)), "Additional items");
}

/** Quote (/d and its PDF): its section headings' totals (Security, Surveillance, Network…, as "Group by category"
 *  makes them). Nothing on invoices and credit notes, on quotes without headings, or when the quote already shows one
 *  price per section. */
export function docCategoryTotals(snap: Pick<DocSnapshot, "kind" | "sections" | "detail">) {
  if (snap.kind !== "quote" || snap.detail === "sections") return [];
  if (snap.sections.filter((s) => s.id !== null && s.title.trim()).length < 2) return [];
  return categoryTotals(
    snap.sections.map((s) => ({ description: "", category: s.id === null ? "Other items" : s.title, total: s.total })),
    "Other items",
  );
}
