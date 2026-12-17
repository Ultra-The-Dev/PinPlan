import { describe, expect, it } from "vitest";
import { categoryFromText, categoryTotals, docCategoryTotals, estimateLineCategory, proposalCategoryTotals } from "@/lib/categorySummary";

const catalog = [
  { id: "cam-outdoor", name: "Outdoor camera", category: "security" as const },
  { id: "motion", name: "Motion sensor", category: "security" as const },
  { id: "wap", name: "Wireless access point", category: "network" as const },
];
const line = (over: Partial<Parameters<typeof estimateLineCategory>[0]>) => ({ key: "k", group: "devices" as const, description: "", labor: false, ...over });

describe("by category above the total", () => {
  it("reads a category from the words before a colon, labor with its material", () => {
    expect(categoryFromText("Ring cameras: Outdoor cam")).toBe("Ring cameras");
    expect(categoryFromText("Ring cameras (labor): Install")).toBe("Ring cameras");
    expect(categoryFromText("Central vac — labor: rough-in")).toBe("Central vac");
    expect(categoryFromText("Central vacuum package")).toBeNull();
  });

  it("sums by category in first-seen order and shows nothing for a single category", () => {
    expect(categoryTotals([{ description: "x", category: "Audio", total: 100 }, { description: "y", category: "audio", total: 50.005 }])).toEqual([]);
    expect(
      categoryTotals([
        { description: "Cameras: dome", total: 300 },
        { description: "Network: WAP", total: 200 },
        { description: "Cameras (labor): install", total: 150 },
        { description: "Misc", total: 25 },
      ]),
    ).toEqual([
      { name: "Cameras", total: 450 },
      { name: "Network", total: 200 },
      { name: "Other", total: 25 },
    ]);
  });

  it("puts a device's material and labor in its catalog category, cable under pre-wire", () => {
    expect(estimateLineCategory(line({ deviceTypeId: "motion" }), catalog)).toBe("Security");
    expect(estimateLineCategory(line({ deviceTypeId: "wap" }), catalog)).toBe("Network");
    // Cameras apart from the alarm, labor with them.
    expect(estimateLineCategory(line({ deviceTypeId: "cam-outdoor" }), catalog)).toBe("Surveillance");
    expect(estimateLineCategory(line({ group: "labor", key: "labor:cam-outdoor", deviceTypeId: "cam-outdoor" }), catalog)).toBe("Surveillance");
    expect(estimateLineCategory(line({ group: "wire", key: "wire:Cat6" }), catalog)).toBe("Pre-wire & cabling");
    expect(estimateLineCategory(line({ group: "labor", key: "labor:wire:Cat6" }), catalog)).toBe("Pre-wire & cabling");
    expect(estimateLineCategory(line({ group: "custom", key: "custom:1", description: "Central vac: master bath pan" }), catalog)).toBe("Central vac");
    expect(estimateLineCategory(line({ group: "custom", key: "custom:2", description: "Trip charge" }), catalog)).toBe("Additional items");
    expect(estimateLineCategory(line({ group: "custom", key: "custom:3", description: "Prewire Cat6 to each camera location" }), catalog)).toBe("Pre-wire & cabling");
    expect(estimateLineCategory(line({ group: "custom", key: "custom:4", description: "Programming", labor: true }), catalog)).toBe("Labor");
  });

  it("proposal: counts optional lines only when chosen; old proposals show nothing", () => {
    const lines = [
      { key: "a", description: "", category: "Security", total: 500, optional: false },
      { key: "b", description: "", category: "Network", total: 200, optional: false },
      { key: "c", description: "", category: "Audio", total: 150, optional: true },
    ];
    expect(proposalCategoryTotals(lines, []).map((r) => r.name)).toEqual(["Security", "Network"]);
    expect(proposalCategoryTotals(lines, ["c"]).map((r) => r.name)).toEqual(["Security", "Network", "Audio"]);
    expect(proposalCategoryTotals(lines.map((l) => ({ ...l, category: undefined })), [])).toEqual([]);
  });

  it("quote: section headings' totals; nothing when the quote shows one price per section", () => {
    const sections = [
      { id: null, title: "", total: 50 },
      { id: "s1", title: "Cameras", total: 900 },
      { id: "s2", title: "Central vacuum", total: 6500 },
    ];
    expect(docCategoryTotals({ kind: "quote", detail: "lines", sections })).toEqual([
      { name: "Other items", total: 50 },
      { name: "Cameras", total: 900 },
      { name: "Central vacuum", total: 6500 },
    ]);
    expect(docCategoryTotals({ kind: "quote", detail: "sections", sections })).toEqual([]);
    expect(docCategoryTotals({ kind: "invoice", detail: "lines", sections })).toEqual([]);
    expect(docCategoryTotals({ kind: "quote", detail: "lines", sections: [{ id: null, title: "", total: 50 }, { id: "s1", title: "Cameras", total: 900 }] })).toEqual([]);
  });
});
