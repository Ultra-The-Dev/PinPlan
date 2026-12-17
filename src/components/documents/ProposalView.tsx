// The "Proposal" look for quotes on the web (client link and editor preview): same content as ProposalPdf.tsx.
// `letterhead={false}`: the client link's own cover already shows the company, title, dates and total.
import { clientTheme } from "@/lib/clientTheme";
import { formatDocDate, formatDocMoney, type DocSnapshot } from "@/lib/documents";
import { fmtPct } from "@/lib/percent";
import { proposalGroups, proposalSummary } from "@/lib/proposalLayout";
import type { DocLive } from "./DocView";

export default function ProposalView({ snap, live, className = "", letterhead = true }: { snap: DocSnapshot; live?: DocLive; className?: string; letterhead?: boolean }) {
  const money = (n: number) => formatDocMoney(n, snap.currency, snap.locale);
  const date = (d: string | null | undefined) => formatDocDate(d, snap.locale);
  const theme = clientTheme(snap.business.brandColor, snap.business.accentColor);
  const c = snap.columns;
  const price = snap.detail !== "sections";
  const groups = proposalGroups(snap);
  const summary = proposalSummary(snap);
  const optional = snap.lines.filter((l) => l.optional && (l.kind ?? "item") === "item");
  const b = snap.business;
  const site = (snap.client.siteAddress || snap.client.billingAddress || "").split(/\n+/).map((x) => x.trim()).filter(Boolean).join(", ");
  const contact = [b.phone, b.email, b.website].filter(Boolean).join(" · ");

  const table = (lines: DocSnapshot["lines"], muted = false) => (
    <table className={`w-full border-collapse text-sm ${muted ? "text-slate-500" : ""}`}>
      <thead>
        <tr className="border-b border-[#111a33] text-left text-[11px] font-semibold tracking-wide uppercase">
          <th className="py-1.5 pr-3 font-semibold">Item</th>
          {c.qty && <th className="w-14 py-1.5 text-right font-semibold">Qty</th>}
          {price && c.unitPrice && <th className="hidden w-28 py-1.5 text-right font-semibold sm:table-cell">Unit price</th>}
          {price && <th className="w-28 py-1.5 text-right font-semibold">Total</th>}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id} className="border-b border-slate-100 align-top">
            <td className="py-2.5 pr-3">
              <div className="font-semibold break-words">{l.description || "—"}</div>
              {l.details ? <div className="mt-0.5 text-xs break-words whitespace-pre-line text-slate-500">{l.details}</div> : null}
              {price && c.unitPrice && c.qty ? <div className="mt-0.5 text-xs text-slate-500 tabular-nums sm:hidden">{money(l.unitPrice)} each</div> : null}
            </td>
            {c.qty && <td className="py-2.5 text-right tabular-nums">{+Number(l.qty).toFixed(2)}</td>}
            {price && c.unitPrice && <td className="hidden py-2.5 text-right tabular-nums sm:table-cell">{money(l.unitPrice)}</td>}
            {price && <td className="py-2.5 text-right tabular-nums">{money(l.net)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <article className={`doc-view bg-white text-sm text-[#111a33] ${className}`} data-testid="proposal-look">
      {letterhead && (
        <header className="px-5 pt-8 sm:px-10">
          <div className="flex flex-wrap items-start justify-between gap-6 border-b-2 pb-4" style={{ borderColor: theme.brand }}>
            {b.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={b.logo} alt={b.name} className="h-[86px] w-[190px] object-contain object-left" />
            ) : (
              <div className="text-xl font-extrabold tracking-tight" style={{ color: theme.brandInk }}>
                {b.name || "Your company"}
              </div>
            )}
            <div className="ml-auto text-right text-xs leading-relaxed text-slate-500">
              {b.name ? <div className="text-sm font-semibold text-[#111a33]">{b.name}</div> : null}
              {[...(b.address ?? "").split(/\n+/), b.phone, b.email, b.website]
                .map((x) => x?.trim())
                .filter(Boolean)
                .map((x, i) => (
                  <div key={i}>{x}</div>
                ))}
            </div>
          </div>
          <h1 className="mt-8 text-3xl font-extrabold tracking-tight">{snap.title}</h1>
          {site ? <div className="mt-1 text-base">{site}</div> : null}
          {groups.length > 1 ? <div className="mt-1 text-slate-500">{groups.map((g) => g.title).filter(Boolean).join(" · ")}</div> : null}
          <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-slate-200 pt-4 sm:grid-cols-[1.6fr_1fr_1fr]">
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Prepared for</dt>
              <dd className="font-semibold">{snap.client.name || "—"}</dd>
              {snap.client.company ? <dd>{snap.client.company}</dd> : null}
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Date</dt>
              <dd>{date(snap.issueDate) || "—"}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Valid until</dt>
              <dd>{date(snap.validUntil) || "—"}</dd>
            </div>
          </dl>
          <div className="mt-6 rounded border border-[#111a33] px-4 py-3">
            <div className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Total</div>
            <div className="text-3xl font-extrabold tabular-nums">{money(snap.totals.total)}</div>
            {snap.totals.deposit != null ? <div className="text-slate-500">Deposit on approval: {money(snap.totals.deposit)}</div> : null}
          </div>
        </header>
      )}

      <div className="px-5 py-7 sm:px-10 sm:py-9">
        {(live?.expired || live?.status === "void") && (
          <div className="mb-5 rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-700">{live.expired ? "This quote has expired." : "This document was voided."}</div>
        )}
        {snap.notes?.trim() ? (
          <section className="mb-8">
            <h2 className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Overview</h2>
            <p className="leading-relaxed whitespace-pre-line text-slate-700">{snap.notes}</p>
          </section>
        ) : null}

        {groups.map((g, i) => (
          <section key={g.id ?? `g${i}`} className={i ? "mt-8" : ""}>
            <h2 className="mb-2 text-lg font-bold">{g.title || "Items"}</h2>
            {table(g.lines)}
            <div className="flex justify-end gap-6 pt-2 font-semibold" data-testid="section-total">
              <span>{g.title ? `${g.title} total` : "Total"}</span>
              <span className="min-w-28 text-right tabular-nums">{money(g.total)}</span>
            </div>
          </section>
        ))}

        {optional.length > 0 && (
          <section className="mt-8">
            <h2 className="mb-2 text-lg font-bold text-slate-600">Optional items (not included in the total)</h2>
            {table(optional, true)}
          </section>
        )}

        <section className="mt-10" data-testid="proposal-summary">
          <h2 className="mb-2 text-lg font-bold">Summary</h2>
          <div className="max-w-md">
            {summary.map((x) => (
              <div key={x.name} className="flex justify-between gap-4 border-b border-slate-100 py-1.5">
                <span>{x.name}</span>
                <span className="tabular-nums">{money(x.total)}</span>
              </div>
            ))}
            <div className="mt-2 space-y-1">
              <Row label="Subtotal" value={money(snap.totals.subtotal)} />
              {snap.totals.discountTotal ? <Row label={`Discount${snap.discount?.type === "pct" ? ` (${fmtPct(snap.discount.value)}%)` : ""}`} value={`−${money(snap.totals.discountTotal)}`} /> : null}
              {snap.fees.map((f) => (
                <Row key={f.id} label={f.label || "Fee"} value={money(f.amount)} />
              ))}
              {snap.totals.taxLines.map((x) => (
                <Row key={x.id} label={`${x.name || "Tax"} (${fmtPct(x.rate)}%)`} value={money(x.amount)} />
              ))}
            </div>
            <div className="mt-2 flex items-baseline justify-between border-t-2 border-[#111a33] pt-2">
              <span className="font-bold">Total</span>
              <span className="text-xl font-extrabold tabular-nums">{money(snap.totals.total)}</span>
            </div>
            {snap.totals.deposit != null ? <Row label="Deposit on approval" value={money(snap.totals.deposit)} strong /> : null}
          </div>
        </section>

        {snap.plansUrl ? (
          <p className="mt-6">
            <a href={snap.plansUrl} target="_blank" rel="noreferrer noopener" className="font-semibold underline" style={{ color: theme.brandInk }}>
              View the plans (PDF)
            </a>
          </p>
        ) : null}
        {snap.terms?.trim() ? (
          <section className="mt-8 leading-relaxed text-slate-600">
            <h2 className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Terms</h2>
            <p className="whitespace-pre-line">{snap.terms}</p>
          </section>
        ) : null}
        {letterhead && (b.name || contact) ? (
          <p className="mt-8 border-t border-slate-100 pt-4">
            <span className="font-semibold">
              Questions about this {snap.title.toLowerCase() === "proposal" ? "proposal" : "quote"}? Get in touch with {b.name || "us"}.
            </span>
            {contact ? <span className="block text-slate-500">{contact}</span> : null}
          </p>
        ) : null}
        {snap.footer ? <p className="mt-6 text-center text-xs whitespace-pre-line text-slate-500">{snap.footer}</p> : null}
      </div>
    </article>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "font-semibold" : ""}`}>
      <span className={strong ? "" : "text-slate-500"}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
