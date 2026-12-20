// "Mark approved" by the office (the client said yes by phone, text or in person): the same follow-up as a client's
// approval on a link (approved quote, a draft deposit invoice, the job approved), with the time it was marked, an
// optional note on how they said yes and how they'll pay. Pure: the web (DocEditor, ProposalPanel) and the server for
// the iPhone/iPad app (appDocuments.ts) use the same code, and the fixed ids mean only one quote and one deposit draft.
import { quoteFromProposal, type ApprovedProposal } from "./docFromEstimate";
import type { DeviceType, OfficeApproval, Product, SalesDoc } from "./types";

export interface OfficeApprovalInput {
  /** When it was marked (ISO time). */
  at: string;
  /** How the client said yes ("OK'd by text"). */
  note?: string | null;
  /** How they'll pay: clientApproval.ts CLIENT_PAY_METHODS ids. */
  paymentMethod?: string | null;
}

const PAY = new Set(["zelle", "check", "wire", "cash"]);

export function officeApproval(input: OfficeApprovalInput): OfficeApproval {
  const note = input.note?.trim().slice(0, 500) || null;
  const paymentMethod = input.paymentMethod && PAY.has(input.paymentMethod) ? input.paymentMethod : null;
  return { at: input.at, note, paymentMethod };
}

/** An existing quote, approved by the office: status, date, and the stamp in its options. */
export function markQuoteApproved(quote: SalesDoc, input: OfficeApprovalInput): SalesDoc {
  return {
    ...quote,
    status: "accepted",
    issueDate: quote.issueDate || input.at.slice(0, 10),
    options: { ...(quote.options ?? {}), officeApproval: officeApproval(input) },
  };
}

/**
 * A client link (proposal) the office approves for the client: the approved quote, as a client's approval makes it
 * (same id, quote-from-<link>), with the optional items as they were sent. The link stays open: if the client signs
 * it later, the signature joins this quote (approvals.ts).
 */
export function quoteFromOfficeApproval(base: SalesDoc, proposal: Pick<ApprovedProposal, "id" | "snapshot">, input: OfficeApprovalInput, catalog?: { types: DeviceType[]; products: Product[] }): SalesDoc {
  const chosen = proposal.snapshot.lines.filter((l) => l.optional && l.included).map((l) => l.key);
  const q = quoteFromProposal(base, { id: proposal.id, snapshot: proposal.snapshot, client_name: null, signature: null, chosen_options: chosen, accepted_total: null, client_note: null, responded_at: null }, catalog);
  return markQuoteApproved({ ...q, issueDate: input.at.slice(0, 10) }, input);
}

/** When a quote was approved: the client's answer, or the office's stamp. */
export function approvedAt(quote: Pick<SalesDoc, "respondedAt" | "options">): string | null {
  return quote.respondedAt ?? quote.options?.approval?.respondedAt ?? quote.options?.officeApproval?.at ?? null;
}
