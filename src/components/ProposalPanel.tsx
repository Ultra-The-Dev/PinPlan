"use client";
// Installer side of client quotes: send the job's pricing as a link (the client reviews the plans, picks options, signs
// and approves), see when it's opened and answered. An approval becomes the job's approved quote, ready to bill.
import { clientPayLabel } from "@/lib/clientApproval";
import { Ban, Check, Copy, ExternalLink, FileSignature, HandCoins, Mail, RefreshCw, Share2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { approveQuoteByOffice, useJobDocs } from "@/lib/docActions";
import { ApproveDialog } from "@/components/documents/DocDialogs";
import { quoteForProposal } from "@/lib/docFromEstimate";
import { useDocSettings } from "@/lib/docSettings";
import { approvalNeedsQuote, docName, documentTotals, formatDocMoney, newDocument, normalizeDocSettings, proposalQuoteId } from "@/lib/documents";
import { formatMoney, type Estimate } from "@/lib/estimate";
import { buildSnapshot, newToken, proposalUrl, type ProposalSnapshot } from "@/lib/proposal";
import { explainCloudError } from "@/lib/cloudCheck";
import { fmtDate, fmtDateTime, msg, t as tr, useT } from "@/lib/i18n";
import { quoteFromOfficeApproval } from "@/lib/officeApproval";
import { listProposals, publishProposal, revokeProposal, type ProposalRow } from "@/lib/proposalCloud";
import { safeSignature } from "@/lib/signatureImage";
import { useEditor } from "@/lib/store";
import { supabaseConfigured } from "@/lib/supabase";
import { SYNCED_EVENT, useSyncStatus } from "@/lib/sync";
import { jobHref } from "@/lib/tabRoutes";
import type { Takeoff } from "@/lib/takeoff";
import { toast } from "@/lib/toast";
import type { PricingSettings, SalesDoc } from "@/lib/types";

const STATUS: Record<ProposalRow["status"], { text: string; cls: string }> = {
  sent: { text: msg("Sent — not opened yet"), cls: "bg-slate-100 text-slate-600" },
  viewed: { text: msg("Opened by client"), cls: "bg-sky-50 text-sky-700" },
  accepted: { text: msg("Approved"), cls: "bg-emerald-50 text-emerald-700" },
  declined: { text: msg("Declined"), cls: "bg-red-50 text-red-700" },
  revoked: { text: msg("Withdrawn"), cls: "bg-slate-100 text-slate-400" },
};

const when = (iso: string | null) => (iso ? fmtDate(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export default function ProposalPanel({ estimate, takeoff, pricing, openForm = 0 }: { estimate: Estimate; takeoff: Takeoff; pricing: PricingSettings; /** Bumped by "Send to client" at the top of the page. */ openForm?: number }) {
  const t = useT();
  const router = useRouter();
  const { project, sheets, markers, runs, closets, catalog, products, settings } = useEditor();
  const { signedIn, userId, authReady } = useSyncStatus();
  const liveDocSettings = useDocSettings();
  const ds = liveDocSettings ?? normalizeDocSettings(settings?.documents, settings?.pricing.currency);
  const { docs } = useJobDocs(project?.id);
  const [rows, setRows] = useState<ProposalRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState(false);
  const [message, setMessage] = useState("");
  // Blank = the company's defaults (Settings → Quotes & invoices); typing a value changes it for this job's link only.
  const [validDays, setValidDays] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProposalSnapshot["detail"]>("lines");
  const [deposit, setDeposit] = useState<string | null>(null);
  // The validity and deposit fields stay folded away (the company defaults apply) until "Change" opens them.
  const [terms, setTerms] = useState(false);
  const [plans, setPlans] = useState(true);
  // "Mark approved" on a link the client hasn't answered (they said yes by phone, text or in person).
  const [approving, setApproving] = useState<ProposalRow | null>(null);
  const panel = useRef<HTMLElement>(null);

  // "Send to client" at the top of the page opens the form here.
  const [seenOpen, setSeenOpen] = useState(openForm);
  if (openForm !== seenOpen) {
    setSeenOpen(openForm);
    if (openForm) setForm(true);
  }
  useEffect(() => {
    if (openForm) panel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openForm]);

  const projectId = project?.id;
  const refresh = useCallback(async () => {
    if (!projectId || !signedIn) return;
    try {
      // Plan reviews (no prices) have their own card on the Takeoff tab.
      setRows((await listProposals(projectId)).filter((r) => r.snapshot.kind !== "review"));
    } catch (e) {
      toast(explainCloudError((e as Error).message), "error");
    }
  }, [projectId, signedIn]);

  useEffect(() => {
    // Load now and every 30 s, so a client's answer shows up while this tab is open.
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [refresh]);

  // A client approved: the Money tab (useApprovedProposalQuote) approves the job, switches on the options they picked
  // and makes the approved quote (locked, with the signature), once, on every step. Shown here when it is there.
  const accepted = rows?.find((r) => r.status === "accepted");
  const approvedQuote: SalesDoc | null = accepted && docs ? quoteForProposal(docs, accepted.id) : null;
  // Jobs approved before approvals became quotes: when the office has since made its own approved quote (or billed from
  // one), that quote stands and no second one is made.
  const handledByHand = !!accepted && !!docs && !approvedQuote && !approvalNeedsQuote(docs, accepted);
  // The hook reloads approvals on each sync; when this card's 30 s poll sees one first, tell it now (once per approval).
  const waiting = !!accepted && !!docs && !approvedQuote && !handledByHand;
  const nudged = useRef(new Set<string>());
  useEffect(() => {
    if (!waiting || !accepted || nudged.current.has(accepted.id)) return;
    nudged.current.add(accepted.id);
    window.dispatchEvent(new CustomEvent(SYNCED_EVENT, { detail: { tables: ["proposals"], projectIds: projectId ? [projectId] : [] } }));
  }, [waiting, accepted, projectId]);

  if (!project) return null;

  const header = (
    <div className="mb-3 flex items-center gap-2">
      <FileSignature className="h-4 w-4 text-brand-600" />
      <h3 className="font-semibold">{t("Quote for the client")}</h3>
      {signedIn && rows && (
        <button className="btn btn-sm btn-icon btn-ghost ml-auto" title={t("Refresh")} aria-label={t("Refresh")} onClick={() => void refresh()}>
          <RefreshCw />
        </button>
      )}
    </div>
  );

  if (supabaseConfigured && !authReady)
    return (
      <section ref={panel} className="card scroll-mt-4 p-5">
        {header}
        <p className="text-sm text-slate-400">{t("Loading…")}</p>
      </section>
    );

  if (!supabaseConfigured || !signedIn)
    return (
      <section ref={panel} className="card scroll-mt-4 p-5">
        {header}
        <p className="text-sm text-slate-500">
          {t("Send the client a link to review the plans and price, pick options and approve with a signature.")}{" "}
          {supabaseConfigured ? t("Sign in to your account first.") : t("Client links aren’t available on this copy of the app. Download the client PDF instead (More → Client PDF).")}
        </p>
        {supabaseConfigured && (
          <Link href="/settings#account" className="btn btn-sm mt-3">
            {t("Sign in")}
          </Link>
        )}
      </section>
    );

  const n = (s: string | null) => {
    if (s == null) return null;
    const v = parseFloat(s);
    return Number.isFinite(v) ? v : null;
  };
  const validValue = validDays ?? String(ds.quoteValidDays || "");
  const depositValue = deposit ?? (ds.depositPct ? String(ds.depositPct) : "");
  const termsSummary = (dep: number | null, days: number | null) =>
    [dep ? t("Deposit {pct}%", { pct: dep }) : t("No deposit"), days ? t.tn("valid {n} day", "valid {n} days", days) : t("no expiry")].join(" · ") +
    (deposit == null && validDays == null ? ` ${t("(your defaults)")}` : "");

  async function publish() {
    if (!project || !userId || !settings) return;
    const token = newToken();
    setBusy(msg("Preparing…"));
    try {
      // Older links for this job stop working; the client always sees the latest price.
      // The client's current link is withdrawn only once the new one is published (a failed publish leaves it working).
      const open = (rows ?? []).filter((r) => r.status === "sent" || r.status === "viewed").map((r) => r.id);
      const row = await publishProposal({
        token,
        projectId: project.id,
        userId,
        includePlans: plans,
        sheets,
        data: { markers, runs, closets, catalog },
        onProgress: setBusy,
        build: (images) =>
          buildSnapshot({
            project, sheets, catalog, takeoff, estimate, business: settings.business, currency: pricing.currency, taxPct: pricing.taxPct,
            message, validDays: n(validValue), detail, depositPct: n(depositValue), images, origin: window.location.origin,
            changeTerms: ds.changeTerms, askPaymentMethod: ds.askPaymentMethod, laborMode: pricing.laborMode,
          }),
      });
      for (const id of open) await revokeProposal(id).catch(() => undefined);
      setRows((rs) => [row, ...(rs ?? []).map((r) => (r.status === "sent" || r.status === "viewed" ? { ...r, status: "revoked" as const } : r))]);
      setForm(false);
      await copy(row.id);
    } catch (e) {
      toast(explainCloudError((e as Error).message), "error");
    } finally {
      setBusy(null);
    }
  }

  const link = (id: string) => proposalUrl(window.location.origin, id);
  async function copy(id: string) {
    try {
      await navigator.clipboard.writeText(link(id));
      toast(tr("Link copied — paste it into a text or email to the client"), "success");
    } catch {
      window.prompt(tr("Copy this link:"), link(id));
    }
  }
  const mailto = (r: ProposalRow) => {
    const biz = settings?.business.name || "us";
    const subject = encodeURIComponent(r.snapshot.title);
    const body = encodeURIComponent(
      `Hi ${project.clientName || "there"},\n\nHere is your quote from ${biz}. You can review the plans and price, choose options and approve it online:\n\n${link(r.id)}\n\nThank you!`,
    );
    return `mailto:${encodeURIComponent(project.clientEmail ?? "")}?subject=${subject}&body=${body}`;
  };
  const share = async (r: ProposalRow) => {
    if (navigator.share) await navigator.share({ title: r.snapshot.title, url: link(r.id) }).catch(() => undefined);
    else await copy(r.id);
  };
  const bill = (q: SalesDoc, what: "deposit" | "balance") => router.push(jobHref(project.id, "money", { step: "quote", doc: q.id, bill: what }));

  const live = (rows ?? []).filter((r) => r.status !== "revoked");
  const old = (rows ?? []).filter((r) => r.status === "revoked");
  const fmtDoc = (x: number) => formatDocMoney(x, ds.currency, ds.locale);

  // The approved quote the office would make for a link: the same quote (quote-from-<link>) a client's approval makes.
  const officeQuote = (r: ProposalRow, at: string, a: { note?: string | null; paymentMethod?: string | null } = {}) =>
    quoteFromOfficeApproval(
      newDocument({ id: proposalQuoteId(r.id), kind: "quote", project, settings: ds, now: at, day: at.slice(0, 10) }),
      r,
      { at, ...a },
      catalog.length ? { types: catalog, products } : undefined,
    );
  async function approveLink(r: ProposalRow, a: { note: string; paymentMethod: string | null }) {
    setApproving(null);
    const at = new Date().toISOString();
    try {
      const input = { at, note: a.note, paymentMethod: a.paymentMethod };
      const { deposit } = await approveQuoteByOffice(officeQuote(r, at, input), input, { all: docs ?? [], settings: ds });
      toast(deposit ? t("Marked approved — the deposit invoice is drafted for you to check") : t("Marked approved"), "success");
    } catch (e) {
      toast(t("Couldn't save the approved quote: {error}", { error: (e as Error).message }), "error");
    }
  }

  return (
    <section ref={panel} className="card scroll-mt-4 p-5">
      {header}
      {rows === null && <p className="text-sm text-slate-400">{t("Loading…")}</p>}
      {live.map((r) => {
        const q = r.status === "accepted" && docs ? quoteForProposal(docs, r.id) : null;
        const dep = q ? documentTotals(q).deposit : null;
        // Approved by the office while the link is still open (the client's signature joins it if they sign later).
        const open = r.status === "sent" || r.status === "viewed";
        const byOffice = open && docs ? quoteForProposal(docs, r.id) : null;
        const officeMark = byOffice?.options?.officeApproval ?? null;
        const officeDep = byOffice ? documentTotals(byOffice).deposit : null;
        return (
          <div key={r.id} className="mb-3 space-y-2.5 rounded-xl p-3 ring-1 ring-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`chip ${STATUS[r.status].cls}`}>{t(STATUS[r.status].text)}</span>
              <span className="text-xs text-slate-400">{t("sent {when}", { when: when(r.created_at) })}</span>
            </div>
            {r.status === "viewed" && r.viewed_at && <p className="text-xs text-slate-500">{t("First opened {when}", { when: when(r.viewed_at) })}</p>}
            {r.status === "accepted" && (
              <div className="space-y-1.5 text-sm">
                <p>
                  <Check className="mr-1 inline h-4 w-4 text-emerald-600" />
                  <strong>{r.client_name}</strong> {t("approved {when} — {amount}", { when: when(r.responded_at), amount: formatMoney(r.accepted_total ?? 0, r.snapshot.currency) })}
                </p>
                {(r.chosen_options?.length ?? 0) > 0 && (
                  <p className="text-xs text-slate-500">
                    {t("Options chosen:")} {r.snapshot.lines.filter((l) => r.chosen_options!.includes(l.key)).map((l) => l.description).join(", ")}
                  </p>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {safeSignature(r.signature) && <img src={safeSignature(r.signature)!} alt={t("Signature of {name}", { name: r.client_name ?? "" })} className="h-14 rounded bg-white ring-1 ring-slate-200" />}
                {clientPayLabel(r.payment_method) && <p className="text-xs text-slate-600">{t("Paying by: {method}", { method: t(clientPayLabel(r.payment_method)!) })}</p>}
                {r.client_note && <p className="text-xs text-slate-500">{t("Note: “{note}”", { note: r.client_note })}</p>}
                {q ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button className="btn btn-sm btn-brand" onClick={() => bill(q, dep ? "deposit" : "balance")}>
                      <HandCoins /> {dep ? t("Bill the deposit ({amount})", { amount: fmtDoc(dep) }) : t("Create invoice")}
                    </button>
                    <Link href={jobHref(project.id, "money", { step: "quote", doc: q.id })} className="text-xs font-medium text-brand-600 hover:underline">
                      {t("Approved quote {name}", { name: docName(q, ds) })}
                    </Link>
                  </div>
                ) : handledByHand ? (
                  <Link href={jobHref(project.id, "money", { step: "quote" })} className="text-xs font-medium text-brand-600 hover:underline">
                    {t("Quotes & invoices")}
                  </Link>
                ) : (
                  <p className="text-xs text-slate-500">{t("Saving the approved quote…")}</p>
                )}
              </div>
            )}
            {byOffice && (
              <div className="space-y-1.5 text-sm">
                <p>
                  <Check className="mr-1 inline h-4 w-4 text-emerald-600" />
                  {officeMark ? t("Marked approved by the office {when}", { when: fmtDateTime(officeMark.at) }) : t("Approved")}
                </p>
                {officeMark?.note && <p className="text-xs text-slate-500">{t("Note: “{note}”", { note: officeMark.note })}</p>}
                {clientPayLabel(officeMark?.paymentMethod) && <p className="text-xs text-slate-600">{t("Paying by: {method}", { method: t(clientPayLabel(officeMark?.paymentMethod)!) })}</p>}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button className="btn btn-sm btn-brand" onClick={() => bill(byOffice, officeDep ? "deposit" : "balance")}>
                    <HandCoins /> {officeDep ? t("Bill the deposit ({amount})", { amount: fmtDoc(officeDep) }) : t("Create invoice")}
                  </button>
                  <Link href={jobHref(project.id, "money", { step: "quote", doc: byOffice.id })} className="text-xs font-medium text-brand-600 hover:underline">
                    {t("Approved quote {name}", { name: docName(byOffice, ds) })}
                  </Link>
                </div>
              </div>
            )}
            {r.status === "declined" && (
              <p className="text-sm text-slate-600">
                {r.client_note
                  ? t("{name} declined {when}: “{note}”", { name: r.client_name ?? t("The client"), when: when(r.responded_at), note: r.client_note })
                  : t("{name} declined {when}.", { name: r.client_name ?? t("The client"), when: when(r.responded_at) })}
              </p>
            )}
            <div className="flex flex-wrap gap-1.5">
              <button className="btn btn-sm" onClick={() => void copy(r.id)}>
                <Copy /> {t("Copy link")}
              </button>
              <a className="btn btn-sm" href={mailto(r)}>
                <Mail /> {t("Email")}
              </a>
              <button className="btn btn-sm" onClick={() => void share(r)}>
                <Share2 /> {t("Share")}
              </button>
              <a className="btn btn-sm" href={link(r.id)} target="_blank" rel="noreferrer">
                <ExternalLink /> {t("Open link")}
              </a>
              {open && docs && !byOffice && (
                <button className="btn btn-sm" onClick={() => setApproving(r)}>
                  <Check /> {t("Mark approved")}
                </button>
              )}
              {open && !byOffice && (
                <button
                  className="btn btn-sm btn-ghost text-slate-500"
                  onClick={async () => {
                    if (!confirm(t("Withdraw this quote? The link will stop working."))) return;
                    await revokeProposal(r.id).catch((e) => toast(e.message, "error"));
                    void refresh();
                  }}
                >
                  <Ban /> {t("Withdraw")}
                </button>
              )}
            </div>
          </div>
        );
      })}

      {approving && (
        <ApproveDialog
          name={approving.snapshot.title}
          deposit={(() => {
            const d = documentTotals(officeQuote(approving, new Date().toISOString())).deposit;
            return d ? fmtDoc(d) : null;
          })()}
          onClose={() => setApproving(null)}
          onSave={(a) => void approveLink(approving, a)}
        />
      )}

      {!form ? (
        <button className={`btn w-full ${live.length ? "" : "btn-brand"}`} onClick={() => setForm(true)} disabled={!estimate.lines.length}>
          <FileSignature /> {live.length ? t("Send an updated quote") : t("Send to client")}
        </button>
      ) : (
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="label">{t("Message to the client")}</span>
            <textarea className="input min-h-20" placeholder={t("Thanks for the walkthrough. Here's the system we discussed…")} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          {terms ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm">
                  <span className="label">{t("Valid for (days)")}</span>
                  <input className="input text-right" inputMode="numeric" placeholder={t("no limit")} value={validValue} onChange={(e) => setValidDays(e.target.value)} />
                </label>
                <label className="text-sm">
                  <span className="label">{t("Deposit %")}</span>
                  <input className="input text-right" inputMode="decimal" placeholder={t("none")} value={depositValue} onChange={(e) => setDeposit(e.target.value)} />
                </label>
              </div>
              <p className="-mt-1 text-xs text-slate-500">
                {t("Changes here are for this client only. Your usual validity and deposit are in Settings.")}{" "}
                <Link href="/settings#invoicing" className="underline">
                  {t("Settings → Quotes & invoices")}
                </Link>
              </p>
            </>
          ) : (
            <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200">
              <span className="min-w-0 flex-1">{termsSummary(n(depositValue), n(validValue))}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTerms(true)}>
                {t("Change")}
              </button>
            </div>
          )}
          <label className="block text-sm">
            <span className="label">{t("Prices shown")}</span>
            <select className="input" value={detail} onChange={(e) => setDetail(e.target.value as ProposalSnapshot["detail"])}>
              <option value="lines">{t("Every line (qty × price)")}</option>
              <option value="sections">{t("Section totals only")}</option>
            </select>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="accent-brand-600" checked={plans} onChange={(e) => setPlans(e.target.checked)} /> {t("Include the marked-up plans")}
          </label>
          <p className="text-xs text-slate-500">
            {plans
              ? t("The client sees your business details, the scope, the plans, this price ({amount}) and your terms.", { amount: formatMoney(estimate.total, pricing.currency) })
              : t("The client sees your business details, the scope, this price ({amount}) and your terms.", { amount: formatMoney(estimate.total, pricing.currency) })}{" "}
            {t("Optional items show as add-ons they can tick. Sending freezes the price; send an updated quote after changes. When they approve, it becomes the job’s approved quote, ready to bill.")}
          </p>
          <div className="flex gap-2">
            <button className="btn" onClick={() => setForm(false)} disabled={!!busy}>
              {t("Cancel")}
            </button>
            <button className="btn btn-brand flex-1" onClick={() => void publish()} disabled={!!busy}>
              {busy ? t(busy) : t("Send & copy link")}
            </button>
          </div>
        </div>
      )}
      {old.length > 0 && <p className="mt-3 text-xs text-slate-400">{t.tn("{n} earlier link withdrawn.", "{n} earlier links withdrawn.", old.length)}</p>}
    </section>
  );
}
