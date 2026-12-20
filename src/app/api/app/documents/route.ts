// Quotes and invoices from the iPad / iPhone app (docs/documents.md "iPad / iPhone"): one POST with an action. Office
// only; everything runs as the caller (their token, RLS) through src/lib/server/appDocuments.ts.
import { requireOffice } from "@/lib/server/auth";
import {
  answerQuote,
  approveProposal,
  createBlank,
  createQuote,
  deleteDraftAction,
  invoiceFromQuoteAction,
  recordPaymentAction,
  saveDocument,
  sendDocument,
  voidDocument,
  type AppInvoiceHow,
} from "@/lib/server/appDocuments";
import { appOrigin, appOriginMissing, rateLimiter } from "@/lib/server/email";
import type { McpContext } from "@/lib/server/mcp/context";
import { McpData, ToolError } from "@/lib/server/mcp/data";
import { anonKey, bearer, supabaseUrl } from "@/lib/server/supabaseAdmin";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const perUser = rateLimiter(60 * 60 * 1000, 600);
const STATUS: Record<string, number> = { not_found: 404, no_access: 403, office_only: 403, read_only: 423, invalid: 409, upstream: 502 };

const str = (v: unknown, max = 200) => (typeof v === "string" && v.length <= max ? v : "");

export async function POST(req: Request): Promise<Response> {
  if (!supabaseUrl() || !anonKey()) return json({ error: "Quotes and invoices in the app need cloud sync, which isn't set up on this server.", code: "unavailable" }, 501);
  const auth = await requireOffice(req);
  if (!auth.ok) return auth.response;
  const token = bearer(req);
  if (!auth.userId || !token) return json({ error: "Sign in to make quotes and invoices.", code: "sign_in_required" }, 401);
  if (perUser.limited(`user:${auth.userId}`)) return json({ error: "That's a lot of changes for one hour. Try again later.", code: "rate_limited" }, 429);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request.", code: "bad_request" }, 400);
  }
  const origin = appOrigin(req);
  const ctx: McpContext = {
    user: { id: auth.userId, email: null, clientId: "app", sessionId: null, token },
    site: origin ?? "",
    data: new McpData({ supabaseUrl: supabaseUrl()!, anonKey: anonKey()!, token }),
  };
  const requestId = str(body.requestId, 100);
  const id = str(body.id, 64);
  try {
    switch (body.action) {
      case "create_quote":
        if (!str(body.jobId, 64) || !requestId) break;
        return json(await createQuote(ctx, { jobId: body.jobId as string, requestId }));
      case "create_blank":
        if (!str(body.jobId, 64) || !requestId || (body.kind !== "quote" && body.kind !== "invoice")) break;
        return json(await createBlank(ctx, { jobId: body.jobId as string, requestId, kind: body.kind }));
      case "save":
        if (!id) break;
        return json(await saveDocument(ctx, { id, stamp: str(body.stamp, 64) || null, patch: body.patch }));
      case "send":
        if (!id) break;
        if (!origin) return appOriginMissing();
        return json(await sendDocument(ctx, { id, origin }));
      case "invoice_from_quote": {
        const how = body.how as AppInvoiceHow | undefined;
        if (!id || !requestId || !how || !["deposit", "progress", "amount", "full", "final"].includes(how.mode)) break;
        return json(await invoiceFromQuoteAction(ctx, { quoteId: id, requestId, how }));
      }
      case "record_payment":
        if (!id || !requestId || typeof body.amount !== "number") break;
        return json(
          await recordPaymentAction(ctx, {
            invoiceId: id,
            requestId,
            amount: body.amount,
            date: str(body.date, 10),
            method: str(body.method, 20),
            reference: str(body.reference, 200) || null,
            note: str(body.note, 2000) || null,
          }),
        );
      case "answer":
        if (!id || typeof body.accepted !== "boolean") break;
        return json(await answerQuote(ctx, { id, accepted: body.accepted, note: str(body.note, 500) || null, paymentMethod: str(body.paymentMethod, 20) || null }));
      case "approve_proposal":
        if (!id) break;
        return json(await approveProposal(ctx, { proposalId: id, note: str(body.note, 500) || null, paymentMethod: str(body.paymentMethod, 20) || null }));
      case "void":
        if (!id) break;
        return json(await voidDocument(ctx, { id }));
      case "delete":
        if (!id) break;
        return json(await deleteDraftAction(ctx, { id }));
    }
    return json({ error: "Invalid request.", code: "bad_request" }, 400);
  } catch (e) {
    if (e instanceof ToolError) return json({ error: e.message, code: e.code ?? "invalid" }, STATUS[e.code ?? "invalid"] ?? 400);
    console.error("[app/documents]", e);
    return json({ error: "Something went wrong. Try again.", code: "server_error" }, 500);
  }
}
