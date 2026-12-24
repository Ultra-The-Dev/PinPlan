import { describe, expect, it } from "vitest";
import { cablesPatch, markerCables, typeCables, typeCablesPatch } from "@/lib/products";

describe("device type default cables", () => {
  it("uses the list when there is one (a TV: three Cat6)", () => {
    expect(typeCables({ defaultWire: "Cat6", defaultWires: ["Cat6", "Cat6", "Cat6"] })).toEqual(["Cat6", "Cat6", "Cat6"]);
  });
  it("falls back to the one default cable, splitting the old HDMI + Cat6", () => {
    expect(typeCables({ defaultWire: "Cat6" })).toEqual(["Cat6"]);
    expect(typeCables({ defaultWire: "HDMI + Cat6", defaultWires: null })).toEqual(["HDMI", "Cat6"]);
    expect(typeCables({ defaultWire: "None" })).toEqual([]);
  });
  it("saves the first cable as defaultWire for older readers, and a list only for several", () => {
    expect(typeCablesPatch(["Cat6", "Cat6", "Cat6"])).toEqual({ defaultWire: "Cat6", defaultWires: ["Cat6", "Cat6", "Cat6"] });
    expect(typeCablesPatch(["Coax"])).toEqual({ defaultWire: "Coax", defaultWires: null });
    expect(typeCablesPatch([])).toEqual({ defaultWire: "None", defaultWires: null });
  });
  it("a new pin gets the type's cables", () => {
    const pin = { ...cablesPatch(typeCables({ defaultWire: "Cat6", defaultWires: ["Cat6", "Cat6", "Cat6"] })) };
    expect(markerCables(pin)).toEqual(["Cat6", "Cat6", "Cat6"]);
  });
});
