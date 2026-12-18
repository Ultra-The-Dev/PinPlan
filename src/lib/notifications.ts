// The notification bell (web; the iPhone / iPad app has its own): rows the server writes when a client answers a quote
// (src/lib/server/approvals.ts, table `notifications`). Rows hold plain values, so the text is made here, translated.
import { CLIENT_PAY_METHODS } from "./clientApproval";
import { jobHref } from "./tabRoutes";

export interface AppNotification {
  id: string;
  project_id: string | null;
  kind: "client_approved" | "client_declined" | string;
  ref: string;
  params: {
    client?: string;
    signer?: string;
    title?: string;
    number?: string;
    total?: number | null;
    currency?: string;
    paymentMethod?: string | null;
    quoteId?: string;
    invoiceId?: string;
  };
  read_at: string | null;
  created_at: string;
}

type Tr = (s: string, vars?: Record<string, string | number>) => string;

/** Who answered and what: "Test Client approved Q-0012". */
export function notificationTitle(n: AppNotification, t: Tr): string {
  const who = n.params.client || n.params.signer || t("The client");
  const what = n.params.number || n.params.title || t("the quote");
  return n.kind === "client_declined" ? t("{who} declined {what}", { who, what }) : t("{who} approved {what}", { who, what });
}

/** The second line: how they'll pay and what's waiting (amounts are formatted by the caller). */
export function notificationDetail(n: AppNotification, t: Tr, money: (amount: number, currency: string) => string): string {
  if (n.kind === "client_declined") return t("Open the job to follow up.");
  const parts: string[] = [];
  if (typeof n.params.total === "number") parts.push(money(n.params.total, n.params.currency || "USD"));
  const pay = CLIENT_PAY_METHODS.find((m) => m.id === n.params.paymentMethod);
  if (pay) parts.push(t("Paying by {method}", { method: t(pay.label) }));
  parts.push(n.params.invoiceId ? t("Job approved · deposit invoice drafted to check and send") : t("Job approved"));
  return parts.join(" · ");
}

/** Where tapping it goes: the draft deposit invoice when there is one, else the approved quote. */
export function notificationHref(n: AppNotification): string | null {
  if (!n.project_id) return null;
  if (n.params.invoiceId) return jobHref(n.project_id, "money", { step: "invoices", doc: n.params.invoiceId });
  if (n.params.quoteId) return jobHref(n.project_id, "money", { step: "quote", doc: n.params.quoteId });
  return jobHref(n.project_id, "money");
}
