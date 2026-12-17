// The "Proposal" look for quotes (DocTemplate "proposal"; src/components/documents/ProposalPdf.tsx and DocView):
// the quote's lines as one table per section, and a summary with one row per section. Pure.
import type { DocSnapshot } from "./documents";

export interface ProposalGroup {
  /** Id of the section heading; null for lines above the first heading. */
  id: string | null;
  title: string;
  lines: DocSnapshot["lines"];
  total: number;
}

/** The counted (not optional) items, by section in document order; empty sections are left out. */
export function proposalGroups(snap: Pick<DocSnapshot, "lines" | "sections">): ProposalGroup[] {
  const totals = new Map(snap.sections.map((x) => [x.id, x.total]));
  const out: ProposalGroup[] = [];
  let cur: ProposalGroup = { id: null, title: "", lines: [], total: totals.get(null) ?? 0 };
  for (const l of snap.lines) {
    if ((l.kind ?? "item") === "section") {
      if (cur.lines.length) out.push(cur);
      cur = { id: l.id, title: l.description.trim(), lines: [], total: totals.get(l.id) ?? 0 };
    } else if (!l.optional) cur.lines.push(l);
  }
  if (cur.lines.length) out.push(cur);
  return out;
}

/** Summary rows: each section's total (lines above the first heading as "Other items"). */
export function proposalSummary(snap: Pick<DocSnapshot, "lines" | "sections">): { name: string; total: number }[] {
  return proposalGroups(snap).map((g) => ({ name: g.title || "Other items", total: g.total }));
}

/** The quote uses the Proposal look (invoices and credit notes keep the classic one). */
export const isProposalLook = (snap: Pick<DocSnapshot, "kind" | "template">) => snap.kind === "quote" && snap.template === "proposal";
