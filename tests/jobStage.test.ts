// Quoting › Approved › Installed › Complete: "Complete" is worked out (installed and fully paid), never stored.
import { describe, expect, it } from "vitest";
import { jobFullyPaid, jobStage } from "@/lib/jobStage";
import type { SalesDoc } from "@/lib/types";

type D = Pick<SalesDoc, "id" | "kind" | "status" | "deleted" | "total" | "balanceDue" | "convertedFrom">;
const quote: D = { id: "q", kind: "quote", status: "accepted", total: 1000, balanceDue: 0, convertedFrom: null };
const inv = (id: string, total: number, balanceDue: number, status: D["status"] = "paid"): D => ({ id, kind: "invoice", status, total, balanceDue, convertedFrom: "q" });

describe("job stage", () => {
  it("an installed job whose quote is billed in full and paid is Complete", () => {
    const docs = [quote, inv("d", 100, 0), inv("f", 900, 0)];
    expect(jobFullyPaid(docs)).toBe(true);
    expect(jobStage("installed", docs)).toBe("complete");
    // Only installed jobs: an approved job that's paid up is still being worked on.
    expect(jobStage("approved", docs)).toBe("approved");
  });

  it("not complete while money is owed, the final invoice isn't out, or one is still a draft", () => {
    expect(jobStage("installed", [quote, inv("d", 100, 0)])).toBe("installed");
    expect(jobStage("installed", [quote, inv("d", 100, 0), inv("f", 900, 400, "partially_paid")])).toBe("installed");
    expect(jobStage("installed", [quote, inv("d", 100, 0), inv("f", 900, 900, "draft")])).toBe("installed");
    expect(jobStage("installed", [])).toBe("installed");
  });

  it("void and deleted documents don't count", () => {
    const docs = [quote, inv("d", 100, 0), inv("f", 900, 0), { ...inv("x", 50, 50, "sent"), status: "void" as const }, { ...inv("y", 50, 50, "sent"), deleted: true }];
    expect(jobStage("installed", docs)).toBe("complete");
  });

  it("invoices made without a quote: complete once all are paid", () => {
    const loose = { ...inv("a", 500, 0), convertedFrom: null };
    expect(jobStage("installed", [loose])).toBe("complete");
  });
});
