// The signed copy filed with the job when a client approves a quote (useSignedCopy), and the bell's text.
import { describe, expect, it } from "vitest";
import { signedAnswer, signedCopyId, signedCopyName } from "@/components/documents/useSignedCopy";
import { notificationDetail, notificationHref, notificationTitle, type AppNotification } from "@/lib/notifications";
import type { SalesDoc } from "@/lib/types";

const quote = (over: Partial<SalesDoc> = {}) =>
  ({
    id: "q1",
    projectId: "job1",
    kind: "quote",
    status: "accepted",
    number: "Q-0012",
    client: { name: "Test Client", company: "" },
    signature: "data:image/png;base64,AAAA",
    signerName: "Test Client",
    respondedAt: "2026-12-18T15:00:00.000Z",
    deleted: false,
    ...over,
  }) as unknown as SalesDoc;

describe("signed copy", () => {
  it("is made for a client-signed, numbered quote", () => {
    expect(signedAnswer(quote())).toEqual({ name: "Test Client", image: "data:image/png;base64,AAAA", at: "2026-12-18T15:00:00.000Z" });
    expect(signedCopyId("q1")).toBe("signed-q1");
    expect(signedCopyName(quote(), "2026-12-18T15:00:00.000Z")).toBe("Signed quote Q-0012 — Test Client — 2026-12-18.pdf");
  });
  it("uses the proposal's signature on a quote made from a proposal", () => {
    const q = quote({ signature: null, signerName: null, respondedAt: null, options: { approval: { source: "proposal", proposalId: "p", signerName: "A B", respondedAt: "2026-12-18T10:00:00.000Z", signature: "data:image/png;base64,BBBB" } } as SalesDoc["options"] });
    expect(signedAnswer(q)?.image).toBe("data:image/png;base64,BBBB");
  });
  it("isn't made without a client signature, a number, or for older answers", () => {
    expect(signedAnswer(quote({ signature: null }))).toBeNull();
    expect(signedAnswer(quote({ number: null }))).toBeNull();
    expect(signedAnswer(quote({ status: "sent" }))).toBeNull();
    expect(signedAnswer(quote({ respondedAt: "2026-11-01T00:00:00.000Z" }))).toBeNull();
    expect(signedAnswer(quote({ kind: "invoice" }))).toBeNull();
  });
  it("keeps file names safe", () => {
    expect(signedCopyName(quote({ client: { name: "A/B: C" } as SalesDoc["client"] }), "2026-12-18T00:00:00Z")).toBe("Signed quote Q-0012 — A-B- C — 2026-12-18.pdf");
  });
});

describe("notification text", () => {
  const t = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));
  const n: AppNotification = {
    id: "n1",
    project_id: "job1",
    kind: "client_approved",
    ref: "p:x",
    params: { client: "Test Client", number: "Q-0012", total: 1300, currency: "USD", paymentMethod: "zelle", quoteId: "q1", invoiceId: "deposit-q1" },
    read_at: null,
    created_at: "2026-12-18T15:00:00.000Z",
  };
  it("says who approved what, how they'll pay and what's waiting", () => {
    expect(notificationTitle(n, t)).toBe("Test Client approved Q-0012");
    expect(notificationDetail(n, t, (a) => `$${a}`)).toBe("$1300 · Paying by Zelle · Job approved · deposit invoice drafted to check and send");
    expect(notificationHref(n)).toBe("/project?id=job1&tab=money&step=invoices&doc=deposit-q1");
  });
  it("a decline goes to the job's Money", () => {
    const d = { ...n, kind: "client_declined", params: { signer: "Sam" } };
    expect(notificationTitle(d, t)).toBe("Sam declined the quote");
    expect(notificationHref(d)).toBe("/project?id=job1&tab=money");
  });
});
