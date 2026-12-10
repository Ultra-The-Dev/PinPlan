// The itemized invoice as the client sees it (client link / preview: DocView) and as a PDF (DocPdf): each section's
// subtotal after its lines, then Subtotal, tax and Total. SHOTS_DIR=<dir> also writes the PDF and the link's data
// there (for screenshots).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderToBuffer } from "@react-pdf/renderer";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocPdfDocument } from "@/components/documents/DocPdf";
import DocView from "@/components/documents/DocView";
import { formatDocMoney, type DocSnapshot } from "@/lib/documents";
import { money } from "@/lib/estimate";
import { sectionedInvoice } from "./fixtures/sectionedInvoice";

const { invoice, snapshot } = sectionedInvoice();
const usd = (n: number) => formatDocMoney(n, "USD", "en-US");
const expected: [string, number][] = [
  ["Security subtotal", money(12 * 45 + 4 * 89.5 + 210)],
  ["Surveillance subtotal", money(6 * 249.99 + 2 * 179)],
  ["Network subtotal", money(3 * 199 + 449)],
  ["Smart home subtotal", money(9 * 65)],
  ["Pre-wire & cabling subtotal", money(1180 * 0.42 + 1180 * 0.35 + 8 * 180)],
  ["Labor subtotal", money(6 * 95 + 12 * 35)],
  ["Additional items subtotal", 150],
];

/** The text in reading order, without markup. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

async function pdfText(buf: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  let out = "";
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    out += " " + c.items.map((i) => ("str" in i ? i.str : "")).join(" ");
  }
  return out.replace(/\s+/g, " ");
}

describe("itemized invoice with section subtotals", () => {
  it("the subtotals add up to the Subtotal, and the Total is Subtotal + tax", () => {
    expect(money(expected.reduce((s, [, n]) => s + n, 0))).toBe(snapshot.totals.subtotal);
    expect(snapshot.totals.total).toBe(money(snapshot.totals.subtotal + snapshot.totals.taxTotal));
    expect(invoice.total).toBe(snapshot.totals.total);
  });

  it("client link / preview: a subtotal row after each section, the totals at the bottom", () => {
    const html = renderToStaticMarkup(<DocView snap={snapshot} letterhead={false} />);
    const s = text(html);
    let at = 0;
    for (const [label, amount] of expected) {
      const i = s.indexOf(`${label} ${usd(amount)}`, at);
      expect(i, label).toBeGreaterThan(at - 1);
      at = i;
    }
    // Then the totals, in order, after the last section.
    const totals = s.indexOf(`Subtotal ${usd(snapshot.totals.subtotal)}`, at);
    expect(totals).toBeGreaterThan(at);
    expect(s.indexOf(`Total ${usd(snapshot.totals.total)}`, totals)).toBeGreaterThan(totals);
    expect(html.match(/data-testid="section-subtotal"/g)).toHaveLength(expected.length);
  });

  it("section totals only: no subtotal rows (the headings carry the totals)", () => {
    const html = renderToStaticMarkup(<DocView snap={{ ...snapshot, detail: "sections" }} />);
    expect(html).not.toContain("section-subtotal");
    expect(text(html)).toContain(`Security ${usd(expected[0][1])}`);
  });

  it("a document without the option shows no subtotal rows", () => {
    const old: DocSnapshot = { ...snapshot };
    delete old.sectionSubtotals;
    expect(renderToStaticMarkup(<DocView snap={old} />)).not.toContain("section-subtotal");
  });

  it("PDF: the same subtotal rows and the total at the bottom", async () => {
    const buf = await renderToBuffer(<DocPdfDocument snap={snapshot} live={{ status: "sent", number: invoice.number, amountPaid: 0, balanceDue: invoice.total }} />);
    const s = await pdfText(buf);
    let at = 0;
    for (const [label, amount] of expected) {
      const i = s.indexOf(`${label} ${usd(amount)}`, at);
      expect(i, label).toBeGreaterThan(at - 1);
      at = i;
    }
    expect(s.indexOf(`Total ${usd(snapshot.totals.total)}`, at)).toBeGreaterThan(at);
    if (process.env.SHOTS_DIR) {
      mkdirSync(process.env.SHOTS_DIR, { recursive: true });
      writeFileSync(path.join(process.env.SHOTS_DIR, "invoice.pdf"), buf);
      writeFileSync(path.join(process.env.SHOTS_DIR, "public-doc.json"), JSON.stringify({ snapshot, kind: "invoice", status: "sent", number: invoice.number, total: invoice.total, amountPaid: 0, balanceDue: invoice.total, dueDate: invoice.dueDate, validUntil: null, respondedAt: null, signerName: null, clientNote: null, paidAt: null, expired: false, overdue: false, payOnline: null }));
    }
  }, 30_000);
});
