// Employee log (docs/crew-links.md): the install crew's no-login link. Pure, so the server route (/api/crew), the crew
// page (/w) and the office's crew log share one set of rules, and tests run without a database.
//
// What the crew sees is built here from the job's rows, and only this: the job address, the plan sheets, and per
// device its letter, colour, type, label, room, cables, closet, notes and whether it has been run. No prices, no
// client name or contact, no other job. A tick is the device's own install progress ("roughed" = cable run), so the
// office sees it in Progress like any other; who and when go into its history.
import { loopSource } from "./loops";
import { applyInstall, isInstallStatus, markable, statusOf } from "./installProgress";
import { markerCables } from "./products";
import type { Closet, DeviceType, InstallState, InstallStatus, Marker, Shape } from "./types";

/** A crew link token: what newToken() makes (24+ URL-safe characters). */
export const CREW_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

/** Most devices marked in one request (a room or a whole floor). */
export const MAX_TICKS = 500;

/** What "ran" sets, and the statuses that already count as run. */
export const RAN: InstallStatus = "roughed";

export interface CrewSheet {
  id: string;
  name: string;
  url: string | null;
  width: number;
  height: number;
}

export interface CrewDevice {
  id: string;
  sheetId: string;
  x: number;
  y: number;
  /** Letters drawn in the pin ("C", "W") and its colour. */
  code: string;
  color: string;
  /** The type's symbol shape (circle, square, triangle, diamond, hexagon, star), as on the plan in the app. */
  shape: Shape;
  /** The type's id (built-in ids get a translated name on the page) and its name as the company wrote it. */
  typeId: string;
  typeName: string;
  label: string;
  room: string;
  /** A count pin stands for this many devices. */
  count: number;
  cables: string[];
  closet: string | null;
  /** A looped spot: the label of the pin whose cable feeds it, and that pin's id (the page draws a line). */
  loopFrom: { id: string; label: string } | null;
  notes: string;
  status: InstallStatus;
  /** Run (roughed or further on). */
  ran: boolean;
  /** Who set the current status, and when. */
  by: string | null;
  at: string | null;
  /** Added to the plan after the link was sent, and not run yet. */
  isNew: boolean;
}

export interface CrewView {
  address: string;
  /** When the link was made (pins added after it are "new"). */
  sentAt: string;
  sheets: CrewSheet[];
  devices: CrewDevice[];
}

export const isRan = (s: InstallStatus) => s !== "planned" && s !== "issue";

/** The crew's view of a job. Devices on sheets the page doesn't show, optional (?) ones and deleted ones are left out. */
export function crewView(input: {
  address: string | null;
  sentAt: string;
  sheets: CrewSheet[];
  markers: Marker[];
  types: Pick<DeviceType, "id" | "name" | "symbol" | "shape" | "color" | "kind">[];
  closets: Pick<Closet, "id" | "name">[];
}): CrewView {
  const types = new Map(input.types.map((t) => [t.id, t]));
  const closets = new Map(input.closets.map((c) => [c.id, c.name]));
  const sheetIds = new Set(input.sheets.map((s) => s.id));
  const devices: CrewDevice[] = input.markers
    .filter((m) => markable(m) && sheetIds.has(m.sheetId))
    .map((m) => {
      const t = types.get(m.deviceTypeId);
      const status = statusOf(m);
      return {
        id: m.id,
        sheetId: m.sheetId,
        x: clamp01(m.x),
        y: clamp01(m.y),
        code: t?.symbol ?? "?",
        color: t?.color ?? "#64748b",
        shape: t?.shape ?? "circle",
        typeId: m.deviceTypeId,
        typeName: t?.name ?? "",
        label: m.label ?? "",
        room: (m.room ?? "").trim(),
        count: m.count && m.count > 1 ? m.count : 1,
        cables: markerCables(m),
        closet: m.closetId ? (closets.get(m.closetId) ?? null) : null,
        loopFrom: (() => {
          const src = loopSource(m, input.markers);
          return src && markable(src) ? { id: src.id, label: src.label || types.get(src.deviceTypeId)?.name || "" } : null;
        })(),
        notes: m.notes ?? "",
        status,
        ran: isRan(status),
        by: m.install?.by ?? null,
        at: m.install?.at ?? null,
        isNew: !isRan(status) && (m.createdAt ?? "") > input.sentAt,
      };
    });
  return { address: input.address ?? "", sentAt: input.sentAt, sheets: input.sheets, devices };
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * A crew tick on one device: checked marks it run (roughed); unchecking takes it back to planned. Returns the new
 * install state, or null when nothing changes or the crew may not change it: a device already past "run" (installed,
 * tested, verified by the office) is never moved by the link, and unchecking only undoes a "run" made through a link.
 */
export function crewTick(state: InstallState | null | undefined, checked: boolean, name: string, now: string): InstallState | null {
  const from = isInstallStatus(state?.status) ? state!.status : "planned";
  const by = crewBy(name);
  if (checked) {
    if (isRan(from)) return null;
    return applyInstall(state, RAN, by, now, { note: "Employee log" });
  }
  // Only a tick made through the link can be taken back through it (not one the office or a technician set in the app).
  const last = state?.history?.at(-1);
  if (from !== RAN || !last?.note?.startsWith("Employee log")) return null;
  return applyInstall(state, "planned", by, now, { note: "Employee log: unchecked" });
}

/** How a crew member is named in the history (what they typed, trimmed and shortened). */
export function crewBy(name: string): string {
  const n = name.replace(/\s+/g, " ").trim().slice(0, 60);
  return n || "Crew";
}

// ---------------- grouping and the office's log ----------------

export interface CrewRoomGroup {
  sheetId: string;
  room: string;
  devices: CrewDevice[];
  ran: number;
  total: number;
}

/** Devices by floor, then room (as typed; devices with no room last, under ""). Rooms keep the plan's order. */
export function crewRooms(view: CrewView): CrewRoomGroup[] {
  const out: CrewRoomGroup[] = [];
  for (const s of view.sheets) {
    const rooms = new Map<string, CrewDevice[]>();
    for (const d of view.devices.filter((x) => x.sheetId === s.id)) {
      const key = d.room.toLowerCase();
      if (!rooms.has(key)) rooms.set(key, []);
      rooms.get(key)!.push(d);
    }
    const keys = [...rooms.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
    for (const k of keys) {
      const list = rooms.get(k)!.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
      out.push({ sheetId: s.id, room: list[0].room, devices: list, ran: list.filter((d) => d.ran).length, total: list.length });
    }
  }
  return out;
}

export interface CrewDayEntry {
  markerId: string;
  label: string;
  by: string;
  at: string;
  checked: boolean;
}

/**
 * What the crew ticked, newest day first: each day (local date of `at`) with its entries, from the devices' install
 * history. Only the employee log's own entries (their note) count.
 */
export function crewLog(markers: Pick<Marker, "id" | "label" | "install" | "deleted">[], dayOf: (iso: string) => string): { day: string; entries: CrewDayEntry[] }[] {
  const days = new Map<string, CrewDayEntry[]>();
  for (const m of markers) {
    if (m.deleted) continue;
    for (const h of m.install?.history ?? []) {
      if (!h.note?.startsWith("Employee log")) continue;
      const day = dayOf(h.at);
      if (!days.has(day)) days.set(day, []);
      days.get(day)!.push({ markerId: m.id, label: m.label, by: h.by ?? "Crew", at: h.at, checked: h.status !== "planned" });
    }
  }
  return [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, entries]) => ({ day, entries: entries.sort((a, b) => b.at.localeCompare(a.at)) }));
}
