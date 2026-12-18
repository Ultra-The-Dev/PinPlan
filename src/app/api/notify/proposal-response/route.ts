// POST /api/notify/proposal-response { token }: the client page calls this right after a client accepts or declines a
// proposal (or approves / asks for changes to a plan review). The server emails the installer who sent it, once.
// Anyone holding the link can call it, so it says nothing about the proposal: 200 when an email went out, 204 when there
// was nothing to send (unknown link, not answered yet, already sent, or email not set up), and never any details.
import { createHash } from "node:crypto";
import { clientApprovedCopyEmail, proposalResponseEmail } from "@/lib/emailTemplates";
import { proposalTotals, proposalUrl, type ProposalSnapshot } from "@/lib/proposal";
import { processProposal } from "@/lib/server/approvals";
import { logNotification } from "@/lib/server/sendGuard";
import { appOrigin, clientIpKey, emailConfigured, rateLimiter, sendEmail, validEmail } from "@/lib/server/email";
import { readJsonLimited } from "@/lib/server/readBody";
import { getAuthUser, serviceConfigured, serviceFetch } from "@/lib/server/supabaseAdmin";

const nothing = () => new Response(null, { status: 204 });
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

const HOUR = 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const perIp = rateLimiter(HOUR, 60);
const perToken = rateLimiter(HOUR, 6);

interface Row {
  id: string;
  owner_id: string;
  project_id: string;
  snapshot: ProposalSnapshot;
  status: string;
  client_name: string | null;
  chosen_options: string[] | null;
  accepted_total: number | null;
  client_note: string | null;
  responded_at: string | null;
  response_notified_at: string | null;
  payment_method?: string | null;
}

export async function POST(req: Request) {
  // Only a token is expected: anything bigger is refused before it is read.
  const read = await readJsonLimited<{ token?: unknown } | null>(req, MAX_BODY_BYTES);
  if (!read.ok) return Response.json({ ok: false }, { status: read.status });
  const body = read.value && typeof read.value === "object" ? read.value : {};
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!TOKEN_RE.test(token)) return Response.json({ ok: false }, { status: 400 });
  // Nothing can be done without the service key.
  if (!serviceConfigured()) return nothing();
  if (perIp.limited(clientIpKey(req)) || perToken.limited(token)) return Response.json({ ok: false }, { status: 429 });
  // The follow-up (approved quote, deposit draft, job approved, the office told in the apps) runs alongside the
  // email: it doesn't need email set up, and it runs once however often this is called (approvals.ts). Any
  // failure is finished by the scheduled backstop.
  const followUp = processProposal(token).catch(() => null);
  try {
    return await answerEmail(req, token);
  } finally {
    await followUp;
  }
}

/** The email to the office (and the client's signed copy), once per answer. */
async function answerEmail(req: Request, token: string): Promise<Response> {
  // Quietly send no email until email is set up.
  if (!emailConfigured()) return nothing();
  // Links in the email need the site address (PINPLAN_APP_URL in production): without it, don't claim or send.
  const origin = appOrigin(req);
  if (!origin) {
    console.warn("[notify] PINPLAN_APP_URL is not set: answer email skipped");
    return nothing();
  }

  // Claim the notification atomically: only an answered proposal that hasn't been notified yet is stamped, so two calls
  // at once (or a reload) can't both send.
  const stamp = new Date().toISOString();
  const filter = `id=eq.${encodeURIComponent(token)}&status=in.(accepted,declined)&response_notified_at=is.null`;
  let row: Row | undefined;
  try {
    const cols = "id,owner_id,project_id,snapshot,status,client_name,chosen_options,accepted_total,client_note,responded_at,response_notified_at";
    const claim = (select: string) =>
      serviceFetch(`/rest/v1/proposals?${filter}&select=${select}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({ response_notified_at: stamp }),
      });
    // payment_method arrived with 20261217002000_client_payment_method.sql: a database without it still notifies.
    let r = await claim(`${cols},payment_method`);
    if (r.status === 400) r = await claim(cols);
    if (!r.ok) {
      // 400/404 here usually means supabase/migrations/20261121010000_email.sql hasn't been run.
      console.warn(`[notify] proposal claim failed: ${r.status}`);
      return nothing();
    }
    row = ((await r.json()) as Row[])[0];
  } catch {
    console.warn("[notify] proposal claim failed: network");
    return nothing();
  }
  if (!row) return nothing();

  const release = () =>
    serviceFetch(`/rest/v1/proposals?id=eq.${encodeURIComponent(token)}&response_notified_at=eq.${encodeURIComponent(stamp)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ response_notified_at: null }),
    }).catch(() => undefined);

  let to: string | null = null;
  try {
    to = (await getAuthUser(row.owner_id))?.email ?? null;
  } catch {
    await release();
    return Response.json({ ok: false }, { status: 502 });
  }
  // The installer's account has no email (or is gone): nothing to do, and nothing to retry.
  if (!to || !validEmail(to)) return nothing();

  const s = row.snapshot ?? ({} as ProposalSnapshot);
  const review = s.kind === "review";
  const chosen = new Set(row.chosen_options ?? []);
  const content = proposalResponseEmail({
    kind: review ? "review" : "proposal",
    outcome: row.status === "accepted" ? "accepted" : "declined",
    companyName: s.business?.name,
    clientName: s.client?.name,
    signerName: row.client_name,
    jobName: s.client?.address || s.client?.name || s.title || "Your job",
    title: s.title,
    acceptedOptions: (s.lines ?? []).filter((l) => l.optional && chosen.has(l.key)).map((l) => l.description),
    total: row.accepted_total,
    currency: s.currency,
    note: row.client_note,
    respondedAt: row.responded_at,
    paymentMethod: row.payment_method,
    jobUrl: `${origin}/project?id=${encodeURIComponent(row.project_id)}&tab=${review ? "takeoff" : "estimate"}`,
  });
  // Replying goes straight to the client, when the proposal has their email.
  const clientEmail = s.client?.email?.trim() ?? "";
  const sent = await sendEmail({
    to,
    ...content,
    replyTo: validEmail(clientEmail) ? clientEmail : undefined,
    idempotencyKey: `proposal-response/${createHash("sha256").update(token).digest("hex").slice(0, 40)}`,
    tags: { type: review ? "plan_review_response" : "proposal_response" },
  });
  if (!sent.ok) {
    // Let a later call try again.
    await release();
    return Response.json({ ok: false }, { status: 502 });
  }
  await logNotification(row.owner_id, to, sent.id);
  // The client's own record: what they approved and the link to their signed copy (the office can reply-to).
  const businessEmail = s.business?.email?.trim() ?? "";
  if (!review && row.status === "accepted" && validEmail(clientEmail) && validEmail(businessEmail)) {
    const totals = proposalTotals(s, row.chosen_options ?? []);
    const copy = clientApprovedCopyEmail({
      companyName: s.business?.name,
      name: s.title || "Quote",
      signerName: row.client_name,
      total: row.accepted_total ?? totals.total,
      currency: s.currency,
      deposit: totals.deposit,
      paymentMethod: row.payment_method,
      respondedAt: row.responded_at,
      url: proposalUrl(origin, token),
    });
    const toClient = await sendEmail({
      to: clientEmail,
      ...copy,
      // Replies go to the company's business email; without one no copy is sent (client mail never shows a login).
      replyTo: businessEmail,
      idempotencyKey: `proposal-client-copy/${createHash("sha256").update(token).digest("hex").slice(0, 40)}`,
      tags: { type: "client_signed_copy" },
    });
    if (toClient.ok) await logNotification(row.owner_id, clientEmail, toClient.id);
  }
  return Response.json({ ok: true });
}
