// GET /api/cron/approvals: the backstop for clients' answers, every 10 minutes (cloudflare/worker.ts; vercel.json on
// Vercel), with Authorization: Bearer <CRON_SECRET>. Finishes any answer the client page didn't report (closed too early,
// a failed run): the approved quote, the deposit draft, the job approved and the office notified. Each answer once.
import { processPending } from "@/lib/server/approvals";
import { requireCron } from "@/lib/server/billing";
import { serviceConfigured } from "@/lib/server/supabaseAdmin";

export async function GET(request: Request) {
  const denied = requireCron(request);
  if (denied) return denied;
  if (!serviceConfigured()) return Response.json({ ok: true, skipped: "not_configured" });
  try {
    const { proposals, quotes } = await processPending();
    const all = [...proposals, ...quotes];
    const count = (s: string) => all.filter((r) => r.status === s).length;
    return Response.json({ ok: true, done: count("done"), skipped: count("skipped"), failed: count("failed") });
  } catch (e) {
    console.error("[approvals] backstop failed:", (e as Error)?.message);
    return Response.json({ ok: false, error: "Couldn't check the clients' answers.", code: "approvals_failed" }, { status: 500 });
  }
}
