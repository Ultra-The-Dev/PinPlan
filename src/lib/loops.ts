// LED loops: one cable feeds several spots of a zone. The first spot keeps the cable and its home run to the closet;
// each further spot is "looped from" the one before it (Marker.loopFrom), carries no cable and no home run, and the plan,
// the crew link and the app draw a line from spot to spot. Same rules in PinPlanCore (Loops.swift).
import { cablesPatch, typeCables } from "./products";
import type { DeviceType, Marker } from "./types";

type Pin = Pick<Marker, "id" | "sheetId" | "x" | "y"> & { loopFrom?: string | null; deleted?: boolean };

/** The pin `m` loops from, if it is live and on the same floor. */
export function loopSource<T extends Pin>(m: Pin, markers: T[]): T | undefined {
  if (!m.loopFrom) return undefined;
  return markers.find((p) => p.id === m.loopFrom && !p.deleted && p.sheetId === m.sheetId);
}

/** Lines to draw on a floor: from each looped spot's source to the spot (relative 0–1 coordinates). */
export function loopLines(markers: Pin[], sheetId: string): { id: string; points: [number, number, number, number] }[] {
  const out: { id: string; points: [number, number, number, number] }[] = [];
  for (const m of markers) {
    if (m.deleted || m.sheetId !== sheetId || !m.loopFrom) continue;
    const src = loopSource(m, markers);
    if (src) out.push({ id: m.id, points: [src.x, src.y, m.x, m.y] });
  }
  return out;
}

/** True when `fromId` already loops (directly or through others) from `id`: looping `id` from it would make a circle. */
export function wouldCircle(markers: Pin[], id: string, fromId: string): boolean {
  const byId = new Map(markers.map((m) => [m.id, m]));
  let cur: string | null | undefined = fromId;
  for (let i = 0; cur && i <= markers.length; i++) {
    if (cur === id) return true;
    cur = byId.get(cur)?.loopFrom;
  }
  return false;
}

/** Pins `m` can loop from: live pins on its floor, not itself and not one that loops from it. */
export function loopChoices<T extends Pin>(m: Pin, markers: T[]): T[] {
  return markers.filter((p) => !p.deleted && p.id !== m.id && p.sheetId === m.sheetId && !wouldCircle(markers, m.id, p.id));
}

/**
 * Patch that loops a pin from another (no cable of its own) or ends its loop (it gets its type's default cables back).
 * The caller drops the pin's home run when it has no cable left (store.updateMarker does).
 */
export function loopPatch(fromId: string | null, type?: Pick<DeviceType, "defaultWire" | "defaultWires">): Pick<Marker, "loopFrom" | "wireType" | "wires"> {
  if (fromId) return { loopFrom: fromId, ...cablesPatch([]) };
  return { loopFrom: null, ...cablesPatch(type ? typeCables(type) : []) };
}

/**
 * When pins are deleted, the spots looped from them stay on the loop: each loops from the nearest live pin up the chain,
 * or, with none left, becomes the zone's first spot and takes the deleted pin's cables. Returns [pin, patch] pairs.
 */
export function reloopAfterDelete<T extends Pin & Pick<Marker, "wireType" | "wires">>(markers: T[], deletedIds: string[]): [T, Partial<Marker>][] {
  const gone = new Set(deletedIds);
  const byId = new Map(markers.map((m) => [m.id, m]));
  const out: [T, Partial<Marker>][] = [];
  const newHead = new Map<string, string>(); // deleted first spot → the spot that took its cable
  for (const m of markers) {
    if (m.deleted || gone.has(m.id) || !m.loopFrom || !gone.has(m.loopFrom)) continue;
    let cur = byId.get(m.loopFrom);
    let first = cur;
    for (let i = 0; cur && (gone.has(cur.id) || cur.deleted) && i <= markers.length; i++) {
      first = cur;
      cur = cur.loopFrom ? byId.get(cur.loopFrom) : undefined;
    }
    if (cur && !cur.deleted && !gone.has(cur.id)) out.push([m, { loopFrom: cur.id }]);
    else if (first && newHead.has(first.id)) out.push([m, { loopFrom: newHead.get(first.id)! }]);
    else {
      if (first) newHead.set(first.id, m.id);
      out.push([m, { loopFrom: null, ...cablesPatch(first ? (first.wires?.length ? first.wires : [first.wireType]) : []) }]);
    }
  }
  return out;
}
