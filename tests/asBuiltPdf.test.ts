// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderAsBuiltPdf } from "@/components/progress/AsBuiltPdf";
import { STATUS_COLORS, statusLabel, statusOrder } from "@/lib/installProgress";
import type { InstallStatus } from "@/lib/types";

describe("as-built PDF", () => {
  it("renders with Wired only (no installed / tested columns)", async () => {
    const counts = { planned: 1, roughed: 2, installed: 0, tested: 0, verified: 1, issue: 0 } as Record<InstallStatus, number>;
    const row = { key: "s1", name: "1st Fl", counts, total: 4, done: 3, pct: 75, runs: { counts, total: 0, done: 0, pct: 0 } };
    const blob = await renderAsBuiltPdf({
      title: "Sample job",
      client: "",
      business: "",
      date: "1/1/2027",
      overall: { counts, total: 4, done: 3, pct: 75, cables: 0, cablesDone: 0 },
      sheets: [row],
      issues: [],
      legend: statusOrder("wired").map((s) => ({ color: STATUS_COLORS[s], name: statusLabel(s, "wired") })),
      order: statusOrder("wired"),
      doneWord: "wired",
      pages: [],
    });
    expect(blob.size).toBeGreaterThan(1000);
  }, 30000);
});
