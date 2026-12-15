// What the connector's read tools share (server-only): links into the app (the job page's own tabs and params,
// src/lib/tabRoutes.ts), paging, the person's day, and the schema bits every list takes.
import { jobHref, type JobTabId } from "@/lib/tabRoutes";
import type { JsonSchema } from "./rpc";

/** A link to a job tab with the params that tab reads (task, photo, device, doc + step, section, form). */
export function appLink(site: string, jobId: string, tab: JobTabId, params: Record<string, string | null | undefined> = {}): string {
  return `${site}${jobHref(jobId, tab, params)}`;
}

export const links = {
  job: (site: string, job: string) => appLink(site, job, "overview"),
  plan: (site: string, job: string) => appLink(site, job, "plan"),
  wiring: (site: string, job: string) => appLink(site, job, "takeoff", { view: "wiring" }),
  task: (site: string, job: string, id: string) => appLink(site, job, "tasks", { task: id }),
  tasks: (site: string, job: string) => appLink(site, job, "tasks"),
  photos: (site: string, job: string) => appLink(site, job, "photos"),
  photo: (site: string, job: string, id: string) => appLink(site, job, "photos", { photo: id }),
  devicePhotos: (site: string, job: string, markerId: string) => appLink(site, job, "photos", { device: markerId }),
  field: (site: string, job: string, section: string, extra: Record<string, string> = {}) => appLink(site, job, "field", { section, ...extra }),
  money: (site: string, job: string, step: "pricing" | "quote" | "changes" | "invoices", doc?: string) => appLink(site, job, "money", { step, doc }),
};

/** The page of `items` asked for, with the total and where the next page starts (null when this is the last). */
export function pageOf<T>(items: T[], offset: number, limit: number): { page: T[]; total: number; next_offset: number | null } {
  const page = items.slice(offset, offset + limit);
  return { page, total: items.length, next_offset: offset + page.length < items.length ? offset + page.length : null };
}

/** YYYY-MM-DD in UTC (the server has no idea of the person's time zone; tools that need their day take a date). */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const schemas = {
  jobId: { type: "string", minLength: 1, maxLength: 64, description: "The job's id (from list_jobs or search)." } as JsonSchema,
  limit: (max: number, def: number): JsonSchema => ({ type: "integer", minimum: 1, maximum: max, default: def, description: `How many to return (1–${max}, default ${def}).` }),
  offset: { type: "integer", minimum: 0, maximum: 100_000, default: 0, description: "Skip this many (for the next page, pass the answer's next_offset)." } as JsonSchema,
  day: (what: string): JsonSchema => ({ type: "string", minLength: 10, maxLength: 10, description: `${what} (YYYY-MM-DD).` }),
  id: (what: string): JsonSchema => ({ type: "string", minLength: 1, maxLength: 64, description: what }),
};

export const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const str = (v: unknown) => (typeof v === "string" ? v : undefined);
export const int = (v: unknown, def: number) => (typeof v === "number" ? v : def);

/** Text cut to `max` characters with an ellipsis. */
export const clip = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Case-insensitive "contains every word" for filters typed by a person ("kitchen", "master bed"). */
export function textMatches(hay: (string | null | undefined)[], q: string | undefined): boolean {
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const h = hay.map((x) => (x ?? "").toLowerCase()).join(" \u0000 ");
  return words.every((w) => h.includes(w));
}
