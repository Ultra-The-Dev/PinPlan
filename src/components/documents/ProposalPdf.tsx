"use client";
// The "Proposal" look for quotes (DocTemplate "proposal"): a cover page (logo with a rule under it, company block,
// the title, job address, a scope line, Prepared for / Date / Valid until, a Total box with the deposit, the notes as
// an overview), then each section as its own table with a "<Section> total" row, then a Summary page (one row per
// section, subtotal, tax, total), terms and a closing line. Footer on every page. Client-facing: English.
import { changeTermsOf, clientPayLabel } from "@/lib/clientApproval";
import { docBrand } from "@/lib/brandDefaults";
import { Document, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatDocDate, formatDocMoney, type DocSnapshot } from "@/lib/documents";
import { proposalGroups, proposalSummary } from "@/lib/proposalLayout";
import type { DocPdfProps } from "./DocPdf";
import { fmtPct } from "@/lib/percent";
import { safeSignature } from "@/lib/signatureImage";

const INK = "#0F2340";
const MUTED = "#64748b";
const LINE = "#e2e8f0";

const s = StyleSheet.create({
  page: { paddingTop: 40, paddingBottom: 60, paddingHorizontal: 50, fontSize: 9.5, fontFamily: "Helvetica", color: INK },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", paddingBottom: 14, borderBottomWidth: 1.5 },
  bizName: { fontFamily: "Helvetica-Bold", fontSize: 10.5 },
  bizLine: { color: MUTED, textAlign: "right", fontSize: 8.5, lineHeight: 1.4 },
  h1: { fontFamily: "Helvetica-Bold", fontSize: 30, lineHeight: 1.15, marginTop: 34, letterSpacing: -0.5 },
  site: { fontSize: 13, lineHeight: 1.3, marginTop: 8 },
  scope: { color: MUTED, marginTop: 6, fontSize: 9.5 },
  cells: { flexDirection: "row", marginTop: 26, paddingTop: 12, borderTopWidth: 0.7, borderTopColor: LINE },
  cell: { flex: 1, paddingRight: 12 },
  label: { fontSize: 7.5, color: MUTED, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 4 },
  strong: { fontFamily: "Helvetica-Bold" },
  totalBox: { marginTop: 26, borderWidth: 1, borderColor: INK, borderRadius: 4, paddingVertical: 14, paddingHorizontal: 16 },
  totalNum: { fontFamily: "Helvetica-Bold", fontSize: 26, lineHeight: 1.2, marginTop: 2 },
  para: { marginTop: 24, fontSize: 9.5, color: "#334155", lineHeight: 1.5 },
  h2: { fontFamily: "Helvetica-Bold", fontSize: 13, marginTop: 20, marginBottom: 6 },
  th: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: INK, paddingBottom: 4, fontFamily: "Helvetica-Bold", fontSize: 7.5, textTransform: "uppercase", letterSpacing: 0.6 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: LINE, paddingVertical: 6 },
  cItem: { flex: 1, paddingRight: 8 },
  cQty: { width: 44, textAlign: "right" },
  cPrice: { width: 78, textAlign: "right" },
  cTotal: { width: 82, textAlign: "right" },
  details: { color: MUTED, fontSize: 8, marginTop: 2 },
  secTotal: { flexDirection: "row", justifyContent: "flex-end", paddingTop: 7, fontFamily: "Helvetica-Bold" },
  sumRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 0.5, borderBottomColor: LINE },
  grand: { flexDirection: "row", justifyContent: "space-between", paddingTop: 8, marginTop: 4, borderTopWidth: 1.5, borderTopColor: INK, fontFamily: "Helvetica-Bold", fontSize: 13 },
  footer: { position: "absolute", bottom: 26, left: 50, right: 50, flexDirection: "row", justifyContent: "space-between", fontSize: 7.5, color: MUTED, borderTopWidth: 0.5, borderTopColor: LINE, paddingTop: 6 },
  signLine: { width: 230, borderTopWidth: 0.7, borderTopColor: INK, paddingTop: 5, fontSize: 8, color: MUTED },
});

export function ProposalPdfDocument({ snap, live, signature }: DocPdfProps) {
  const brand = docBrand(snap.business.brandColor);
  const money = (n: number) => formatDocMoney(n, snap.currency, snap.locale);
  const date = (d: string | null | undefined) => formatDocDate(d, snap.locale);
  const number = live?.number ?? snap.number;
  const c = snap.columns;
  const price = snap.detail !== "sections";
  const groups = proposalGroups(snap);
  const summary = proposalSummary(snap);
  const optional = snap.lines.filter((l) => l.optional && (l.kind ?? "item") === "item");
  const changeTerms = changeTermsOf(snap);
  const site = snap.client.siteAddress || snap.client.billingAddress || "";
  const oneLine = (x: string | null | undefined) => (x ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean).join(", ");
  const b = snap.business;
  const contact = [b.phone, b.email, b.website].filter(Boolean).join(" · ");

  const head = (
    <View style={s.th}>
      <Text style={s.cItem}>Item</Text>
      {c.qty && <Text style={s.cQty}>Qty</Text>}
      {price && c.unitPrice && <Text style={s.cPrice}>Unit price</Text>}
      {price && <Text style={s.cTotal}>Total</Text>}
    </View>
  );
  const row = (l: DocSnapshot["lines"][number]) => (
    <View style={s.row} key={l.id} wrap={false}>
      <View style={s.cItem}>
        <Text style={s.strong}>{l.description || "—"}</Text>
        {l.details ? <Text style={s.details}>{l.details}</Text> : null}
      </View>
      {c.qty && <Text style={s.cQty}>{+Number(l.qty).toFixed(2)}{c.unit && l.unit && l.unit !== "each" ? ` ${l.unit}` : ""}</Text>}
      {price && c.unitPrice && <Text style={s.cPrice}>{money(l.unitPrice)}</Text>}
      {price && <Text style={s.cTotal}>{money(l.net)}</Text>}
    </View>
  );

  return (
    <Document title={`${snap.title} ${number ?? ""}`.trim()} author={b.name || undefined}>
      <Page size="LETTER" style={s.page}>
        <View style={s.footer} fixed>
          <Text style={{ flex: 1, marginRight: 16 }}>{snap.footer || [b.name, oneLine(b.address), b.phone, b.website].filter(Boolean).join(" · ")}</Text>
          <Text render={({ pageNumber }) => [oneLine(site), `Page ${pageNumber}`].filter(Boolean).join(" · ")} />
        </View>
        {/* Cover */}
        <View style={[s.head, { borderBottomColor: brand }]}>
          <View style={{ maxWidth: 240 }}>
            {b.logo ? (
              // Any logo fits the same 2.2:1 box (0.9 in tall at most), proportions kept, left-aligned.
              <View style={{ width: 143, height: 65 }}>
                {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
                <Image src={b.logo} style={{ width: "100%", height: "100%", objectFit: "contain", objectPosition: "left center" }} />
              </View>
            ) : (
              <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 18, color: brand }}>{b.name || " "}</Text>
            )}
          </View>
          <View style={{ alignItems: "flex-end", maxWidth: 260 }}>
            {b.name ? <Text style={[s.bizName, { textAlign: "right" }]}>{b.name}</Text> : null}
            {[...(b.address ?? "").split(/\n+/), b.phone, b.email, b.website].map((x) => x?.trim()).filter(Boolean).map((x, i) => (
              <Text key={i} style={s.bizLine}>
                {x}
              </Text>
            ))}
          </View>
        </View>

        <Text style={s.h1}>{snap.title}</Text>
        {site ? <Text style={s.site}>{oneLine(site)}</Text> : null}
        {groups.length > 1 ? <Text style={s.scope}>{groups.map((g) => g.title).filter(Boolean).join(" · ")}</Text> : null}

        <View style={s.cells}>
          <View style={[s.cell, { flex: 1.6 }]}>
            <Text style={s.label}>Prepared for</Text>
            <Text style={s.strong}>{snap.client.name || "—"}</Text>
            {snap.client.company ? <Text>{snap.client.company}</Text> : null}
            {[snap.client.email, snap.client.phone].filter(Boolean).map((x) => (
              <Text key={x} style={{ color: MUTED }}>
                {x}
              </Text>
            ))}
          </View>
          <View style={s.cell}>
            <Text style={s.label}>Date</Text>
            <Text>{date(snap.issueDate) || "—"}</Text>
            {number ? (
              <>
                <Text style={[s.label, { marginTop: 8 }]}>Number</Text>
                <Text>{number}</Text>
              </>
            ) : null}
          </View>
          <View style={s.cell}>
            <Text style={s.label}>Valid until</Text>
            <Text>{date(snap.validUntil) || "—"}</Text>
          </View>
        </View>

        <View style={s.totalBox} wrap={false}>
          <Text style={s.label}>Total</Text>
          <Text style={s.totalNum}>{money(snap.totals.total)}</Text>
          {snap.totals.deposit != null ? <Text style={{ marginTop: 4, color: MUTED }}>Deposit on approval: {money(snap.totals.deposit)}</Text> : null}
        </View>

        {snap.notes ? (
          <View style={s.para}>
            <Text style={s.label}>Overview</Text>
            <Text>{snap.notes}</Text>
          </View>
        ) : null}

        {/* One table per section */}
        <View break>
          {groups.map((g, i) => (
            <View key={g.id ?? `g${i}`} style={{ marginTop: i ? 18 : 0 }}>
              <View wrap={false}>
                <Text style={[s.h2, { marginTop: 0 }]}>{g.title || "Items"}</Text>
                {head}
                {g.lines[0] ? row(g.lines[0]) : null}
              </View>
              {g.lines.slice(1).map(row)}
              <View style={s.secTotal} wrap={false}>
                <Text style={{ marginRight: 16 }}>{g.title ? `${g.title} total` : "Total"}</Text>
                <Text style={{ width: 82, textAlign: "right" }}>{money(g.total)}</Text>
              </View>
            </View>
          ))}

          {optional.length ? (
            <View style={{ marginTop: 18 }}>
              <Text style={[s.h2, { marginTop: 0 }]}>Optional items (not included in the total)</Text>
              {head}
              {optional.map(row)}
            </View>
          ) : null}
        </View>

        {/* Summary */}
        <View break>
          <Text style={[s.h2, { marginTop: 0 }]}>Summary</Text>
          {summary.map((x) => (
            <View style={s.sumRow} key={x.name}>
              <Text>{x.name}</Text>
              <Text>{money(x.total)}</Text>
            </View>
          ))}
          <View style={[s.sumRow, { borderBottomWidth: 0, marginTop: 6 }]}>
            <Text style={{ color: MUTED }}>Subtotal</Text>
            <Text>{money(snap.totals.subtotal)}</Text>
          </View>
          {snap.totals.discountTotal ? (
            <View style={[s.sumRow, { borderBottomWidth: 0 }]}>
              <Text style={{ color: MUTED }}>Discount{snap.discount?.type === "pct" ? ` (${fmtPct(snap.discount.value)}%)` : ""}</Text>
              <Text>-{money(snap.totals.discountTotal)}</Text>
            </View>
          ) : null}
          {snap.fees.map((f) => (
            <View style={[s.sumRow, { borderBottomWidth: 0 }]} key={f.id}>
              <Text style={{ color: MUTED }}>{f.label || "Fee"}</Text>
              <Text>{money(f.amount)}</Text>
            </View>
          ))}
          {snap.totals.taxLines.map((x) => (
            <View style={[s.sumRow, { borderBottomWidth: 0 }]} key={x.id}>
              <Text style={{ color: MUTED }}>
                {x.name || "Tax"} ({fmtPct(x.rate)}%)
              </Text>
              <Text>{money(x.amount)}</Text>
            </View>
          ))}
          <View style={s.grand}>
            <Text>Total</Text>
            <Text>{money(snap.totals.total)}</Text>
          </View>
          {snap.totals.deposit != null ? (
            <View style={[s.sumRow, { borderBottomWidth: 0, marginTop: 2 }]}>
              <Text style={s.strong}>Deposit on approval</Text>
              <Text style={s.strong}>{money(snap.totals.deposit)}</Text>
            </View>
          ) : null}

          {snap.plansUrl ? <Text style={[s.para, { color: brand }]}>Plans: {snap.plansUrl}</Text> : null}
          {snap.terms ? (
            <View style={s.para}>
              <Text style={s.label}>Terms</Text>
              <Text>{snap.terms}</Text>
            </View>
          ) : null}
          {changeTerms ? (
            <View style={s.para} wrap={false}>
              <Text style={s.label}>Changes to the work</Text>
              <Text>{changeTerms}</Text>
            </View>
          ) : null}

          {snap.requireSignature ? (
            signature?.image && safeSignature(signature.image) ? (
              <View style={{ marginTop: 24 }} wrap={false}>
                <Text style={s.label}>Approved</Text>
                {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
                <Image src={signature.image} style={{ height: 46, width: 160, objectFit: "contain" }} />
                <Text style={{ color: MUTED }}>
                  {signature.name ?? ""}
                  {signature.at ? ` · ${new Date(signature.at).toLocaleDateString(snap.locale || "en-US")}` : ""}
                </Text>
                {clientPayLabel(signature.paymentMethod) ? <Text style={{ color: MUTED }}>Payment method: {clientPayLabel(signature.paymentMethod)}</Text> : null}
              </View>
            ) : (
              <View style={{ marginTop: 36, flexDirection: "row", justifyContent: "space-between" }} wrap={false}>
                <Text style={s.signLine}>Approved by (signature)</Text>
                <Text style={[s.signLine, { width: 140 }]}>Date</Text>
              </View>
            )
          ) : null}

          {b.name || contact ? (
            <View style={[s.para, { marginTop: 30 }]} wrap={false}>
              <Text style={s.strong}>Questions about this {snap.title.toLowerCase() === "proposal" ? "proposal" : "quote"}? Get in touch with {b.name || "us"}.</Text>
              {contact ? <Text style={{ color: MUTED, marginTop: 2 }}>{contact}</Text> : null}
            </View>
          ) : null}
        </View>

      </Page>
    </Document>
  );
}
