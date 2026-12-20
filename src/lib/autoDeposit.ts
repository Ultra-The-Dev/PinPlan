// The deposit invoice drafted when a client approves a quote (accept and sign). Pure: the server (approvals.ts) and the
// web's MoneyTab (useAutoDepositInvoice) build the same draft with the same id, so only one is ever made.
import { AUTO_DEPOSIT_SINCE, autoDepositId } from "./clientApproval";
import { documentTotals, invoiceFromQuote, invoicesFromQuote } from "./documents";
import { approvedAt } from "./officeApproval";
import type { DocumentSettings, SalesDoc } from "./types";

/** The deposit invoice to draft for this quote, or null (not client-approved since the feature, no deposit, already billed). */
export function autoDepositFor(quote: SalesDoc, all: SalesDoc[], input: { now: string; day: string; settings: DocumentSettings }): SalesDoc | null {
  if (quote.kind !== "quote" || quote.deleted || quote.status !== "accepted") return null;
  // The client's answer, or the office's Mark approved (officeApproval.ts).
  const answered = approvedAt(quote);
  if (!answered || answered < AUTO_DEPOSIT_SINCE) return null;
  if (invoicesFromQuote(quote.id, all).length) return null;
  const deposit = documentTotals(quote).deposit ?? 0;
  if (!(deposit > 0) || !quote.deposit) return null;
  const how = quote.deposit.type === "pct" ? { mode: "deposit" as const, pct: quote.deposit.value } : { mode: "amount" as const, amount: deposit };
  return invoiceFromQuote(quote, how, { id: autoDepositId(quote.id), ...input, prior: [] });
}
