import type { Closet, Marker } from "./types";

type Pin = Pick<Marker, "sheetId" | "deviceTypeId" | "closetId" | "deleted">;

/** The closet most of these pins run to (first seen wins a tie), if any is still there. */
function mostUsed(pins: Pin[], closets: Closet[]): Closet | undefined {
  const n = new Map<string, number>();
  for (const p of pins) if (p.closetId) n.set(p.closetId, (n.get(p.closetId) ?? 0) + 1);
  let best: Closet | undefined;
  let bestN = 0;
  for (const [id, k] of n) {
    const c = closets.find((x) => x.id === id);
    if (c && k > bestN) [best, bestN] = [c, k];
  }
  return best;
}

/**
 * The home-run closet a new device gets, from where the job's own pins run: devices of the same type on this floor,
 * then on the job; then devices of the same category (lighting, security…) on this floor, then on the job; then the
 * job's main closet (where most devices run). With nothing placed yet: an equipment closet (this floor first), else
 * any closet (this floor first). So a job whose LEDs on the upper floors run to a laundry-room panel while everything
 * else runs to the basement keeps doing that. Same rules in PinPlanCore (Editing.swift defaultCloset).
 */
export function defaultCloset(
  closets: Closet[],
  sheetId: string,
  typeId?: string,
  markers: Pin[] = [],
  categoryOf: (typeId: string) => string | undefined = () => undefined,
): Closet | undefined {
  const live = closets.filter((c) => !c.deleted);
  const pins = markers.filter((m) => !m.deleted);
  const same = typeId ? pins.filter((m) => m.deviceTypeId === typeId) : [];
  const cat = typeId ? categoryOf(typeId) : undefined;
  const kin = cat ? pins.filter((m) => categoryOf(m.deviceTypeId) === cat) : [];
  return (
    mostUsed(same.filter((m) => m.sheetId === sheetId), live) ??
    mostUsed(same, live) ??
    mostUsed(kin.filter((m) => m.sheetId === sheetId), live) ??
    mostUsed(kin, live) ??
    mostUsed(pins, live) ??
    live.find((c) => c.kind === "equipment" && c.sheetId === sheetId) ??
    live.find((c) => c.kind === "equipment") ??
    live.find((c) => c.sheetId === sheetId) ??
    live[0]
  );
}
