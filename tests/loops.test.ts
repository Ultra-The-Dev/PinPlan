import { describe, expect, it } from "vitest";
import { loopChoices, loopLines, loopPatch, loopSource, reloopAfterDelete, wouldCircle } from "@/lib/loops";
import { cableCounts, markerCables } from "@/lib/products";
import { SEED } from "@/lib/catalog";
import { computeTakeoff } from "@/lib/takeoff";
import type { Marker } from "@/lib/types";
import { portSchedule } from "@/lib/wiring";

const pin = (id: string, o: Partial<Marker> = {}) => ({ id, sheetId: "s1", x: 0.1, y: 0.2, wireType: "18/4", wires: null, loopFrom: null, ...o }) as Marker;

describe("LED loops", () => {
  it("a looped spot has no cable of its own; ending the loop gives back the type's cables", () => {
    expect(loopPatch("a")).toEqual({ loopFrom: "a", wires: null, wireType: "None" });
    expect(markerCables({ ...pin("b"), ...loopPatch("a") })).toEqual([]);
    expect(loopPatch(null, { defaultWire: "18/4", defaultWires: null })).toEqual({ loopFrom: null, wires: null, wireType: "18/4" });
  });

  it("counts one cable per zone: a bed with both sides on one wire", () => {
    const pins = [pin("s14"), { ...pin("s15"), ...loopPatch("s14") }];
    expect(cableCounts(pins.flatMap(markerCables))).toEqual([{ type: "18/4", count: 1 }]);
  });

  it("draws a line from the source to each looped spot on that floor only", () => {
    const pins = [pin("a", { x: 0.1, y: 0.1 }), pin("b", { x: 0.2, y: 0.3, loopFrom: "a" }), pin("c", { sheetId: "s2", loopFrom: "a" }), pin("d", { loopFrom: "gone" })];
    expect(loopLines(pins, "s1")).toEqual([{ id: "b", points: [0.1, 0.1, 0.2, 0.3] }]);
    expect(loopSource(pins[2], pins)).toBeUndefined(); // another floor
    expect(loopLines([pins[0], { ...pins[1], deleted: false }, { ...pin("e"), deleted: true, loopFrom: "a" }], "s1")).toHaveLength(1);
  });

  it("never makes a circle", () => {
    const pins = [pin("a"), pin("b", { loopFrom: "a" }), pin("c", { loopFrom: "b" }), pin("z", { sheetId: "s2" })];
    expect(wouldCircle(pins, "a", "c")).toBe(true);
    expect(wouldCircle(pins, "c", "a")).toBe(false);
    expect(loopChoices(pins[0], pins).map((p) => p.id)).toEqual([]);
    expect(loopChoices(pins[2], pins).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("deleting a spot keeps the rest of the loop together", () => {
    // a → b → c: deleting b makes c loop from a.
    const chain = [pin("a"), pin("b", { loopFrom: "a", wireType: "None" }), pin("c", { loopFrom: "b", wireType: "None" })];
    expect(reloopAfterDelete(chain, ["b"]).map(([m, p]) => [m.id, p])).toEqual([["c", { loopFrom: "a" }]]);
    // Deleting the first spot: the next one takes its cable, the others loop from it.
    const star = [pin("a", { wires: ["18/4", "Cat6"] }), pin("b", { loopFrom: "a", wireType: "None" }), pin("c", { loopFrom: "a", wireType: "None" })];
    expect(reloopAfterDelete(star, ["a"]).map(([m, p]) => [m.id, p])).toEqual([
      ["b", { loopFrom: null, wires: ["18/4", "Cat6"], wireType: "18/4" }],
      ["c", { loopFrom: "b" }],
    ]);
  });

  it("takeoff and the port schedule: two spots, one 18/4 to the closet, both counted as devices", () => {
    const sheets = [{ id: "s1", projectId: "p", name: "1st", pageNumber: 1, order: 0, imageId: "i", width: 1000, height: 800, pxPerFt: 10 }];
    const closets = [{ id: "c1", projectId: "p", sheetId: "s1", kind: "equipment", x: 0.9, y: 0.9, name: "Basement" }];
    const head = pin("s14", { deviceTypeId: "led-spot-ceiling", closetId: "c1", label: "S14" } as Partial<Marker>);
    const spot = { ...pin("s15", { deviceTypeId: "led-spot-ceiling", closetId: "c1", label: "S15" } as Partial<Marker>), ...loopPatch("s14") };
    const runs = [{ id: "r1", projectId: "p", sheetId: "s1", kind: "wire", points: [0.1, 0.2, 0.9, 0.2, 0.9, 0.9], measuredFt: 80, markerId: "s14", closetId: "c1", wireType: "18/4" }];
    const t = computeTakeoff({ sheets, markers: [head, spot], runs, closets } as never);
    expect(t.total.counts["led-spot-ceiling"]).toBe(2);
    expect(t.total.wireRuns).toEqual({ "18/4": 1 });
    const ports = portSchedule({ project: { id: "p" }, sheets, markers: [head, spot], runs, closets } as never, SEED as never);
    expect(ports.map((r) => r.deviceLabel)).toEqual(["S14"]);
  });
});
