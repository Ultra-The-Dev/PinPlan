// The company's pricing and takeoff preferences as stored in the cloud (companyPreferences.ts: the "pricing" section of
// document_settings.preferences, the "takeoff" section of company_settings.preferences), applied to pricing settings.
// Pure, so the browser's sync and the server (the Claude connector, src/lib/server/mcp/) read them the same way.
import type { PricingSettings } from "./types";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

export const TAKEOFF_FIELDS = ["wireSlackPct", "wireDropFt", "floorHeightFt"] as const;

/** Wire prices per foot from stored data: only sane, non-negative numbers under short names. */
export function wirePricesFrom(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, p] of Object.entries(obj(v))) if (k && k.length <= 100 && typeof p === "number" && Number.isFinite(p) && p >= 0) out[k] = p;
  return out;
}

/** `p` with the company's pricing section (markup, tax, labor tax, labor mode, wire prices, tentative items, currency) put in. */
export function applyPricingSection(p: PricingSettings, v: unknown): PricingSettings {
  const o = obj(v);
  const currency = str(o.currency, 10).trim();
  // Labor is taxed unless the section says it isn't (sections written before the setting have no taxLabor).
  const rest: PricingSettings = { ...p };
  delete rest.taxLabor;
  return {
    ...rest,
    ...(o.taxLabor === false ? { taxLabor: false } : {}),
    markupPct: num(o.markupPct, p.markupPct),
    taxPct: num(o.taxPct, p.taxPct),
    laborMode: o.laborMode === "separate" || o.laborMode === "combined" ? o.laborMode : p.laborMode,
    wirePrices: "wirePrices" in o ? wirePricesFrom(o.wirePrices) : p.wirePrices,
    includeTentative: typeof o.includeTentative === "boolean" ? o.includeTentative : p.includeTentative,
    currency: currency || p.currency,
  };
}

/** `p` with the company's takeoff section (wire slack %, drop per home run, floor height) put in. */
export function applyTakeoffSection(p: PricingSettings, v: unknown): PricingSettings {
  const o = obj(v);
  const next = { ...p };
  for (const k of TAKEOFF_FIELDS) next[k] = Math.max(0, num(o[k], p[k]));
  return next;
}

/** A stored section's value ({"value": …, "updatedAt": …}), or undefined when there is none. */
export function sectionValue(prefs: unknown, key: string): unknown {
  const s = obj(prefs)[key];
  return s && typeof s === "object" && "value" in (s as object) ? (s as { value: unknown }).value : undefined;
}
