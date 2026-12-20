// "Mark approved" by the office (src/lib/officeApproval.ts): the stamp, the quote made from a client link, and the
// deposit invoice drafted for it like a client's approval.
import { describe, expect, it } from "vitest";
import { autoDepositFor } from "@/lib/autoDeposit";
import { autoDepositId, clientPayMethodOf } from "@/lib/clientApproval";
import { quoteForProposal } from "@/lib/docFromEstimate";
import { documentTotals, newDocument, normalizeDocSettings, proposalQuoteId, withTotals } from "@/lib/documents";
import { approvedAt, markQuoteApproved, officeApproval, quoteFromOfficeApproval } from "@/lib/officeApproval";
import type { ProposalSnapshot } from "@/lib/proposal";
import type { Project, SalesDoc } from "@/lib/types";

const AT = "2026-12-19T18:30:00.000Z";
const S = normalizeDocSettings({});
const project: Project = { id: "p1", clientName: "Test Client", clientEmail: "", clientPhone: "", address: "1 Test St", status: "estimate", billduDocs: [], createdAt: AT, updatedAt: AT };
const input = { now: AT, day: AT.slice(0, 10), settings: S };

function sentQuote(over: Partial<SalesDoc> = {}): SalesDoc {
  return withTotals({
    ...newDocument({ id: "q1", kind: "quote", project, settings: S, now: AT, day: "2026-12-10" }),
    status: "sent",
    lines: [{ id: "a", kind: "item", description: "Camera", qty: 4, unitPrice: 250, taxable: false }],
    deposit: { type: "pct", value: 10 },
    ...over,
  });
}

const snapshot = {
  title: "Quote — 1 Test St",
  createdAt: "2026-12-18T12:00:00.000Z",
  validUntil: null,
  currency: "USD",
  taxPct: 0,
  detail: "lines",
  depositPct: 10,
  terms: "",
  client: { name: "Test Client", email: "", phone: "", address: "1 Test St" },
  lines: [
    { key: "dev:cam", description: "Camera", qty: 4, unit: "ea", unitPrice: 250, total: 1000, group: "devices" },
    { key: "opt:door", description: "Doorbell", qty: 1, unit: "ea", unitPrice: 300, total: 300, group: "devices", optional: true, included: true },
    { key: "opt:tv", description: "TV mount", qty: 1, unit: "ea", unitPrice: 200, total: 200, group: "devices", optional: true, included: false },
  ],
} as unknown as ProposalSnapshot;

describe("office approval", () => {
  it("keeps a short note and only known payment methods", () => {
    expect(officeApproval({ at: AT, note: "  OK'd by text  ", paymentMethod: "check" })).toEqual({ at: AT, note: "OK'd by text", paymentMethod: "check" });
    expect(officeApproval({ at: AT, note: "   ", paymentMethod: "bitcoin" })).toEqual({ at: AT, note: null, paymentMethod: null });
    expect(officeApproval({ at: AT, note: "x".repeat(900) }).note).toHaveLength(500);
  });

  it("approves a quote with the time it was marked, and drafts its deposit invoice", () => {
    const q = markQuoteApproved(sentQuote(), { at: AT, note: "Said yes on the phone", paymentMethod: "cash" });
    expect(q.status).toBe("accepted");
    expect(q.issueDate).toBe("2026-12-10");
    expect(approvedAt(q)).toBe(AT);
    expect(clientPayMethodOf(q)).toBe("cash");
    const inv = autoDepositFor(q, [q], input)!;
    expect(inv.id).toBe(autoDepositId("q1"));
    expect(inv.status).toBe("draft");
    expect(inv.total).toBe(100);
    expect(inv.options?.clientPayMethod).toBe("cash");
  });

  it("an approval stamped before deposits were drafted automatically makes none", () => {
    const q = markQuoteApproved(sentQuote(), { at: "2026-12-01T00:00:00.000Z" });
    expect(autoDepositFor(q, [q], input)).toBeNull();
  });

  it("a client link approved by the office becomes the link's approved quote, with the options as sent", () => {
    const base = newDocument({ id: proposalQuoteId("tok1"), kind: "quote", project, settings: S, now: AT, day: AT.slice(0, 10) });
    const q = withTotals(quoteFromOfficeApproval(base, { id: "tok1", snapshot }, { at: AT, note: "In person" }));
    expect(q.id).toBe("quote-from-tok1");
    expect(q.status).toBe("accepted");
    expect(q.issueDate).toBe("2026-12-19");
    expect(q.signature ?? null).toBeNull();
    expect(q.options?.approval?.chosenOptions).toEqual(["opt:door"]);
    expect(q.options?.officeApproval).toEqual({ at: AT, note: "In person", paymentMethod: null });
    expect(documentTotals(q).total).toBe(1300);
    expect(quoteForProposal([q], "tok1")?.id).toBe(q.id);
    expect(autoDepositFor(q, [q], input)?.total).toBe(130);
  });
});
