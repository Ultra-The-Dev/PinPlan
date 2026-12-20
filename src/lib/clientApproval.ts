// Accept and sign (quotes at /d, proposals at /p): what the client picks and reads before signing. The client says how
// they'll pay (information only: nothing is charged here) and reads the change-order disclaimer above the signature.
// Stored by respond_document / respond_proposal (20261217002000_client_payment_method.sql). Client-facing: English.
import type { PaymentMethod } from "./types";

export type ClientPayMethod = "zelle" | "cash" | "wire" | "check" | "unsure";

export const CLIENT_PAY_METHODS: { id: ClientPayMethod; label: string; hint: string }[] = [
  { id: "zelle", label: "Zelle", hint: "Instant bank transfer" },
  { id: "check", label: "Check", hint: "Mailed or handed over" },
  { id: "wire", label: "Wire / bank transfer", hint: "Wire or ACH" },
  { id: "cash", label: "Cash", hint: "Paid in person" },
];

/** The wording the owner approved. A company can change or clear it in Settings › Invoicing. */
export const DEFAULT_CHANGE_TERMS =
  "This estimate covers only the work listed above. If you change or add any locations or work, those changes will be charged separately based on the change, and may be billed on a change order after the job is done. Changes must be approved in writing, preferably by text message. Verbal approvals are not accepted.";

/** The disclaimer a link shows: its own frozen copy; links made before this (or by the iPad app) get the default. */
export const changeTermsOf = (snap: { changeTerms?: string | null }): string =>
  typeof snap.changeTerms === "string" ? snap.changeTerms.trim() : DEFAULT_CHANGE_TERMS;

export function clientPayLabel(m: string | null | undefined): string | null {
  return CLIENT_PAY_METHODS.find((x) => x.id === m)?.label ?? null;
}

/** The payment method to suggest when recording a payment for a client who chose this one. */
export function recordedMethod(m: string | null | undefined): PaymentMethod | null {
  switch (m) {
    case "zelle":
      return "zelle";
    case "cash":
      return "cash";
    case "check":
      return "check";
    case "wire":
      return "ach";
    default:
      return null;
  }
}

/** True when the server is still on the version without the payment-method argument (before the migration). */
export const missingNewArgs = (message: string) => /could not find the function|schema cache|does not exist|PGRST202/i.test(message);

/** How the client said they'd pay for an approved quote: from its link (/d), or the proposal it was made from (/p). */
export function clientPayMethodOf(doc: { paymentMethod?: string | null; options?: { approval?: { paymentMethod?: string | null } | null; officeApproval?: { paymentMethod?: string | null } | null; clientPayMethod?: string | null } | null }): ClientPayMethod | null {
  const m = doc.paymentMethod ?? doc.options?.approval?.paymentMethod ?? doc.options?.officeApproval?.paymentMethod ?? doc.options?.clientPayMethod ?? null;
  return CLIENT_PAY_METHODS.some((x) => x.id === m) ? (m as ClientPayMethod) : null;
}

/**
 * An invoice's "How to pay" for a client who said how they'd pay: only the matching details (Zelle → the Zelle
 * address, check → who to make it out to, wire → the bank details; the general instructions always), when the company
 * filled that one in. Otherwise all of them, as before.
 */
export function shownPayment<P extends { instructions: string; bank: string; zelle: string; checkPayable: string }>(payment: P, method: string | null | undefined): P {
  const only = method === "zelle" ? "zelle" : method === "check" ? "checkPayable" : method === "wire" ? "bank" : null;
  if (!only || !payment[only]?.trim()) return payment;
  return { ...payment, bank: only === "bank" ? payment.bank : "", zelle: only === "zelle" ? payment.zelle : "", checkPayable: only === "checkPayable" ? payment.checkPayable : "" };
}

/** Quotes approved from this date on get their deposit invoice drafted automatically (not ones approved before). */
export const AUTO_DEPOSIT_SINCE = "2026-12-17T00:00:00.000Z";

/** The fixed id of the deposit invoice drafted for an approved quote, so two devices never draft two. */
export const autoDepositId = (quoteId: string) => `deposit-${quoteId}`;
