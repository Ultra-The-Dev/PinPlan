// Accept and sign: how the client says they'll pay, the change disclaimer, and the deposit invoice drafted on approval.
import { describe, expect, it } from "vitest";
import { useAutoDepositInvoice, autoDepositFor } from "@/components/documents/useAutoDepositInvoice";
import { AUTO_DEPOSIT_SINCE, autoDepositId, changeTermsOf, clientPayLabel, clientPayMethodOf, DEFAULT_CHANGE_TERMS, recordedMethod, shownPayment } from "@/lib/clientApproval";
import { quoteFromProposal } from "@/lib/docFromEstimate";
import { buildDocSnapshot, documentTotals, invoiceFromQuote, newDocument, normalizeDocSettings, snapshotHash, withTotals } from "@/lib/documents";
import { clientApprovedCopyEmail, documentResponseEmail } from "@/lib/emailTemplates";
import { DEFAULT_SETTINGS } from "@/lib/catalog";
import type { ProposalSnapshot } from "@/lib/proposal";
import type { DocLine, Project, SalesDoc } from "@/lib/types";

const NOW = "2026-12-17T15:00:00.000Z";
const DAY = "2026-12-17";
const S = normalizeDocSettings({ taxes: [{ id: "ny", name: "NY Sales Tax", rate: 8.875, default: true }] });
const project: Project = { id: "p1", clientName: "Jane Client", clientEmail: "jane@example.com", clientPhone: "555", address: "12 Maple Ridge Rd", status: "estimate", billduDocs: [], createdAt: NOW, updatedAt: NOW };
const item = (id: string, qty: number, unitPrice: number): DocLine => ({ id, kind: "item", description: "Camera", qty, unitPrice, taxable: true });

function approvedQuote(over: Partial<SalesDoc> = {}): SalesDoc {
  return withTotals({
    ...newDocument({ id: "q1", kind: "quote", project, settings: S, now: NOW, day: DAY }),
    status: "accepted",
    respondedAt: NOW,
    signerName: "Jane Client",
    paymentMethod: "zelle",
    lines: [item("a", 10, 100)],
    deposit: { type: "pct", value: 30 },
    ...over,
  });
}

describe("payment choice", () => {
  it("labels, and the method to suggest when recording the payment", () => {
    expect(clientPayLabel("wire")).toBe("Wire / bank transfer");
    expect(clientPayLabel("bitcoin")).toBeNull();
    expect(recordedMethod("wire")).toBe("ach");
    expect(recordedMethod("zelle")).toBe("zelle");
    expect(recordedMethod("unsure")).toBeNull();
  });

  it("is read from the quote's link answer, else from the proposal approval it was made from", () => {
    expect(clientPayMethodOf({ paymentMethod: "check" })).toBe("check");
    expect(clientPayMethodOf({ options: { approval: { paymentMethod: "cash" } } })).toBe("cash");
    expect(clientPayMethodOf({ paymentMethod: "nonsense" })).toBeNull();
    expect(clientPayMethodOf({})).toBeNull();
  });

  it("an invoice shows only the matching payment details, when the company filled that one in", () => {
    const p = { instructions: "Thanks!", bank: "Acct 123", zelle: "pay@acme.com", checkPayable: "Acme LLC", payUrl: "" };
    expect(shownPayment(p, "zelle")).toEqual({ ...p, bank: "", checkPayable: "" });
    expect(shownPayment(p, "check")).toEqual({ ...p, bank: "", zelle: "" });
    expect(shownPayment(p, "wire")).toEqual({ ...p, zelle: "", checkPayable: "" });
    // Cash, not sure, nothing chosen, or the matching detail left blank: everything, as before.
    expect(shownPayment(p, "cash")).toEqual(p);
    expect(shownPayment(p, "unsure")).toEqual(p);
    expect(shownPayment(p, null)).toEqual(p);
    expect(shownPayment({ ...p, zelle: "" }, "zelle")).toEqual({ ...p, zelle: "" });
  });

  it("carries into the invoice made from the quote, and into what the client sees", () => {
    const inv = invoiceFromQuote(approvedQuote(), { mode: "full" }, { id: "i1", now: NOW, day: DAY, settings: S });
    expect(inv.options?.clientPayMethod).toBe("zelle");
    const snap = buildDocSnapshot(inv, { settings: S, business: DEFAULT_SETTINGS.business, now: NOW });
    expect(snap.clientPayMethod).toBe("zelle");
    const plain = invoiceFromQuote(approvedQuote({ paymentMethod: null }), { mode: "full" }, { id: "i2", now: NOW, day: DAY, settings: S });
    expect(plain.options?.clientPayMethod).toBeUndefined();
  });

  it("an approval on a proposal link keeps the payment choice on the approved quote", () => {
    const snap = { version: 1, title: "Quote", message: "", createdAt: NOW, validUntil: null, currency: "USD", taxPct: 0, detail: "lines", depositPct: null, terms: "", business: DEFAULT_SETTINGS.business, client: { name: "", email: "", phone: "", address: "" }, scope: [], floors: [], lines: [] } as unknown as ProposalSnapshot;
    const base = newDocument({ id: "pq", kind: "quote", project, settings: S, now: NOW, day: DAY });
    const q = quoteFromProposal(base, { id: "tok", snapshot: snap, client_name: "Jane", signature: null, chosen_options: [], accepted_total: 0, client_note: null, responded_at: NOW, payment_method: "wire" });
    expect(q.options?.approval?.paymentMethod).toBe("wire");
    expect(clientPayMethodOf(q)).toBe("wire");
  });
});

describe("change disclaimer", () => {
  it("quote links carry the company's wording (the owner's default), and changing it doesn't make links stale", () => {
    const q = approvedQuote({ status: "sent" });
    const snap = buildDocSnapshot(q, { settings: S, business: DEFAULT_SETTINGS.business, now: NOW });
    expect(snap.changeTerms).toBe(DEFAULT_CHANGE_TERMS);
    expect(snap.askPaymentMethod).toBe(true);
    expect(DEFAULT_CHANGE_TERMS).toContain("Verbal approvals are not accepted.");
    const custom = buildDocSnapshot(q, { settings: { ...S, changeTerms: "Changes cost extra.", askPaymentMethod: false }, business: DEFAULT_SETTINGS.business, now: NOW });
    expect(custom.changeTerms).toBe("Changes cost extra.");
    expect(custom.askPaymentMethod).toBe(false);
    expect(snapshotHash(custom)).toBe(snapshotHash(snap));
    // Invoices don't show it.
    const inv = buildDocSnapshot({ ...q, kind: "invoice" }, { settings: S, business: DEFAULT_SETTINGS.business, now: NOW });
    expect(inv.changeTerms).toBeUndefined();
  });

  it("links made before (or by the iPad app) show the default; an emptied one shows none", () => {
    expect(changeTermsOf({})).toBe(DEFAULT_CHANGE_TERMS);
    expect(changeTermsOf({ changeTerms: "" })).toBe("");
    expect(changeTermsOf({ changeTerms: "  Mine.  " })).toBe("Mine.");
  });
});

describe("deposit invoice drafted on approval", () => {
  const input = { now: NOW, day: DAY, settings: S };

  it("drafts the deposit invoice for a quote the client just approved, with a fixed id", () => {
    const q = approvedQuote();
    const inv = autoDepositFor(q, [q], input)!;
    expect(inv).not.toBeNull();
    expect(inv.id).toBe(autoDepositId("q1"));
    expect(inv.kind).toBe("invoice");
    expect(inv.status).toBe("draft");
    expect(inv.invoiceType).toBe("deposit");
    expect(inv.convertedFrom).toBe("q1");
    expect(inv.total).toBe(documentTotals(q).deposit);
    expect(inv.options?.clientPayMethod).toBe("zelle");
  });

  it("a fixed-amount deposit bills that amount", () => {
    const q = approvedQuote({ deposit: { type: "fixed", value: 250 } });
    const inv = autoDepositFor(q, [q], input)!;
    expect(inv.total).toBe(250);
  });

  it("nothing for quotes approved before, without a deposit, not approved, or already billed", () => {
    const q = approvedQuote();
    expect(autoDepositFor(approvedQuote({ respondedAt: "2026-12-01T00:00:00.000Z" }), [], input)).toBeNull();
    expect(autoDepositFor(approvedQuote({ deposit: null }), [], input)).toBeNull();
    expect(autoDepositFor(approvedQuote({ status: "sent", respondedAt: null }), [], input)).toBeNull();
    // Marked approved by the office (no client answer): the office bills it itself.
    expect(autoDepositFor(approvedQuote({ respondedAt: null }), [], input)).toBeNull();
    const billed = invoiceFromQuote(q, { mode: "full" }, { id: "i9", now: NOW, day: DAY, settings: S });
    expect(autoDepositFor(q, [q, billed], input)).toBeNull();
    expect(AUTO_DEPOSIT_SINCE < NOW).toBe(true);
  });

  it("a proposal approval (answer kept on the quote's options) counts too", () => {
    const q = approvedQuote({ respondedAt: null, options: { approval: { source: "proposal", proposalId: "t", signerName: "Jane", respondedAt: NOW } } });
    expect(autoDepositFor(q, [q], input)?.id).toBe(autoDepositId("q1"));
  });

  it("is a hook", () => {
    expect(typeof useAutoDepositInvoice).toBe("function");
  });
});

describe("emails", () => {
  it("the office hears how the client will pay", () => {
    const e = documentResponseEmail({ outcome: "accepted", title: "Quote", number: "Q-0012", signerName: "Jane", jobName: "12 Maple", total: 1000, paymentMethod: "check", url: "https://x.test/j" });
    expect(e.text).toContain("Paying by");
    expect(e.text).toContain("Check");
  });

  it("the client gets a record with the link to their signed copy", () => {
    const e = clientApprovedCopyEmail({ companyName: "Acme Low Voltage", name: "Quote Q-0012", signerName: "Jane", total: 1089.38, deposit: 326.81, currency: "USD", paymentMethod: "zelle", respondedAt: NOW, url: "https://x.test/d?t=abc" });
    expect(e.subject).toBe("Approved: Quote Q-0012 — Acme Low Voltage");
    expect(e.text).toContain("https://x.test/d?t=abc");
    expect(e.text).toContain("$1,089.38");
    expect(e.text).toContain("$326.81");
    expect(e.text).toContain("Zelle");
    const unsure = clientApprovedCopyEmail({ name: "Quote", paymentMethod: "unsure", url: "https://x.test/p?t=1" });
    expect(unsure.text).not.toContain("Paying by");
  });
});
