// The "Proposal" look for quotes: a table per section with "<Section> total", a summary, a cover in the PDF.
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderToBuffer } from "@react-pdf/renderer";
import { renderToStaticMarkup } from "react-dom/server";
import { DocPdfDocument } from "@/components/documents/DocPdf";
import DocView from "@/components/documents/DocView";
import { DEFAULT_SETTINGS } from "@/lib/catalog";
import { buildDocSnapshot, newDocument, normalizeDocSettings, withTotals } from "@/lib/documents";
import { isProposalLook, proposalGroups, proposalSummary } from "@/lib/proposalLayout";
import type { DocLine, Project } from "@/lib/types";

const NOW = "2026-12-10T15:00:00.000Z";
const S = normalizeDocSettings({ taxes: [{ id: "st", name: "Sales tax", rate: 8.875, default: true }] });
const project: Project = { id: "p1", clientName: "Sample Client", clientEmail: "client@example.com", clientPhone: "", address: "1 Sample Rd", status: "approved", billduDocs: [], createdAt: NOW, updatedAt: NOW };
const item = (id: string, description: string, qty: number, unitPrice: number, extra: Partial<DocLine> = {}): DocLine => ({ id, description, qty, unitPrice, taxable: true, ...extra });
const sec = (id: string, description: string): DocLine => ({ id, kind: "section", description, qty: 0, unitPrice: 0, taxable: false });

function quote(template: "proposal" | "classic", kind: "quote" | "invoice" = "quote") {
  const base = newDocument({ id: "q1", kind, project, settings: S, now: NOW, day: "2026-12-10" });
  const lines = [
    item("a0", "Site survey", 1, 100),
    sec("s1", "Cameras"),
    item("a1", "Outdoor camera", 4, 250, { details: "Includes mounting" }),
    item("a2", "Camera install", 4, 50),
    sec("s2", "Wi-Fi network"),
    item("b1", "Access point", 2, 200),
    item("b2", "Extra access point", 1, 200, { optional: true }),
    sec("s3", "Empty section"),
  ];
  const doc = withTotals({ ...base, title: "Proposal", lines, notes: "Overview of the whole job.", options: { ...base.options, template } }, []);
  return buildDocSnapshot(doc, { settings: S, business: { ...DEFAULT_SETTINGS.business, name: "Sample Co" }, now: NOW });
}

describe("proposal look", () => {
  it("groups counted lines by section, skips empty sections and optional lines", () => {
    const snap = quote("proposal");
    const g = proposalGroups(snap);
    expect(g.map((x) => [x.title, x.lines.map((l) => l.id), x.total])).toEqual([
      ["", ["a0"], 100],
      ["Cameras", ["a1", "a2"], 1200],
      ["Wi-Fi network", ["b1"], 400],
    ]);
    expect(proposalSummary(snap)).toEqual([
      { name: "Other items", total: 100 },
      { name: "Cameras", total: 1200 },
      { name: "Wi-Fi network", total: 400 },
    ]);
    expect(snap.totals.subtotal).toBe(1700);
  });

  it("only quotes use it; other layouts and invoices are unchanged", () => {
    expect(isProposalLook(quote("proposal"))).toBe(true);
    expect(isProposalLook(quote("classic"))).toBe(false);
    expect(isProposalLook(quote("proposal", "invoice"))).toBe(false);
    expect(renderToStaticMarkup(<DocView snap={quote("classic")} />)).not.toContain("proposal-look");
  });

  it("web: the overview, a table per section with its total, and the summary", () => {
    const html = renderToStaticMarkup(<DocView snap={quote("proposal")} />);
    expect(html).toContain('data-testid="proposal-look"');
    expect(html).toContain("Overview of the whole job.");
    expect(html).toContain("Cameras total");
    expect(html).toContain("Wi-Fi network total");
    expect(html).toContain("Optional items (not included in the total)");
    expect(html).toContain("Summary");
    expect(html).toContain("Questions about this proposal? Get in touch with Sample Co.");
  });

  it("PDF renders (cover, sections, summary)", async () => {
    const buf = await renderToBuffer(<DocPdfDocument snap={quote("proposal")} />);
    expect(buf.subarray(0, 4).toString()).toBe("%PDF");
  }, 30000);
});
