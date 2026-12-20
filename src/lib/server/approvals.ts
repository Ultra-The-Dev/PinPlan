// What happens when a client answers a quote (server-only; docs/documents.md "When a client answers"). Runs right after
// the answer (the client page calls /api/notify/*) and again from the scheduled backstop (/api/cron/approvals) for any
// answer that wasn't finished, so nothing depends on someone opening the job afterwards.
//
// On an approval:
//   1. a proposal (/p) becomes the job's approved quote (the proposal's frozen lines, the signature and how the client
//      said they'd pay), with the same id the web app uses, so the two can never make two;
//   2. the deposit invoice is drafted from the approved quote (a draft only: the office checks and sends it);
//   3. the job is marked approved and the options the client picked are switched on;
//   4. the office (company owner, team owners and admins) gets a notification in the apps and a phone banner.
// On a decline only step 4. Every write adds and never overwrites (a draft someone already edited or deleted stays as
// it is), and the answer is stamped done last, so a run that stops halfway is simply finished by the next one.
//
// Runs with the service key: the database's own rules for numbering and the answer fields still apply.
import { autoDepositFor } from "@/lib/autoDeposit";
import { AUTO_DEPOSIT_SINCE } from "@/lib/clientApproval";
import { quoteFromProposal, type ApprovedProposal } from "@/lib/docFromEstimate";
import { approvalNeedsQuote, newDocument, proposalQuoteId, today } from "@/lib/documents";
import { estimateLineId } from "@/lib/estimate";
import type { ProposalSnapshot } from "@/lib/proposal";
import { selectColumns, toLocal, toRemote } from "@/lib/syncMap";
import type { DeviceType, DocumentSettings, EstimateLine, Product, Project, SalesDoc } from "@/lib/types";
import { pushToUsers } from "./apns";
import { assembleCatalog, assembleSettings } from "./mcp/data";
import { editStampAfter } from "./mcp/pins";
import { serviceConfigured, serviceFetch } from "./supabaseAdmin";

type Rec = Record<string, unknown>;
const enc = encodeURIComponent;

export type ApprovalKind = "client_approved" | "client_declined";

export interface ApprovalResult {
  status: "done" | "skipped" | "not_found" | "failed";
  quoteId?: string;
  invoiceId?: string;
  notified?: number;
  pushed?: number;
  reason?: string;
}

class DbError extends Error {}

async function rows(path: string): Promise<Rec[]> {
  const r = await serviceFetch(path);
  if (!r.ok) throw new DbError(`${path.split("?")[0]}: ${r.status}`);
  const v = (await r.json()) as unknown;
  return Array.isArray(v) ? (v as Rec[]) : [];
}

async function rpc<T>(name: string, body: Rec): Promise<T> {
  const r = await serviceFetch(`/rest/v1/rpc/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new DbError(`rpc ${name}: ${r.status}`);
  return (await r.json()) as T;
}

/** Insert rows that aren't there yet (never overwrites, never brings back a deleted row); the rows actually inserted. */
async function insertNew(table: string, payload: Rec[], onConflict = "id"): Promise<Rec[]> {
  if (!payload.length) return [];
  const r = await serviceFetch(`/rest/v1/${table}?on_conflict=${onConflict}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new DbError(`insert ${table}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 200)}`);
  const v = (await r.json().catch(() => [])) as unknown;
  return Array.isArray(v) ? (v as Rec[]) : [];
}

async function patch(table: string, filter: string, body: Rec): Promise<Rec[]> {
  const r = await serviceFetch(`/rest/v1/${table}?${filter}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new DbError(`update ${table}: ${r.status}`);
  const v = (await r.json().catch(() => [])) as unknown;
  return Array.isArray(v) ? (v as Rec[]) : [];
}

// ---------------------------------------------------------------- the job's data

interface Job {
  project: Project;
  owner: string;
  canWrite: boolean;
}

async function loadJob(projectId: string): Promise<Job | null> {
  const p = (await rows(`/rest/v1/projects?id=eq.${enc(projectId)}&select=${selectColumns("projects")}`))[0];
  if (!p || p.deleted) return null;
  const owner = await rpc<string | null>("billing_owner", { pid: projectId });
  if (!owner) return null;
  // A company whose subscription lapsed is read-only: it hears about the answer, but nothing is written to its jobs.
  // Not knowing fails the run (the backstop tries again) rather than writing to a locked company.
  const canWrite = (await rpc<boolean>("team_can_write", { owner })) === true;
  return { project: toLocal("projects", p) as unknown as Project, owner, canWrite };
}

async function jobDocs(projectId: string): Promise<SalesDoc[]> {
  return (await rows(`/rest/v1/sales_documents?project_id=eq.${enc(projectId)}&select=${selectColumns("salesDocs")}&order=id.asc&limit=1000`)).map(
    (r) => toLocal("salesDocs", r) as unknown as SalesDoc,
  );
}

async function companySettings(owner: string): Promise<DocumentSettings> {
  const [docRows, companyRows] = await Promise.all([
    rows(`/rest/v1/document_settings?owner_id=eq.${enc(owner)}&select=config,preferences&limit=1`).catch(() =>
      rows(`/rest/v1/document_settings?owner_id=eq.${enc(owner)}&select=config&limit=1`),
    ),
    rows(`/rest/v1/company_settings?owner_id=eq.${enc(owner)}&select=preferences&limit=1`).catch(() => [] as Rec[]),
  ]);
  return assembleSettings(docRows[0] ?? null, companyRows[0] ?? null).documents;
}

/** The company's catalog without prices: only what sorts the approved quote into sections (Security, Surveillance…). */
async function catalogOf(owner: string): Promise<{ types: DeviceType[]; products: Product[] } | undefined> {
  try {
    const [typeRows, productRows] = await Promise.all([
      rows(`/rest/v1/device_types?owner_id=eq.${enc(owner)}&select=${selectColumns("deviceTypes")}&order=id.asc&limit=2000`),
      rows(`/rest/v1/products?owner_id=eq.${enc(owner)}&select=${selectColumns("products")}&order=id.asc&limit=2000`),
    ]);
    const c = assembleCatalog({ owner, typeRows, typePrices: [], productRows, productPrices: [] });
    return c.catalog.length ? { types: c.catalog, products: c.products } : undefined;
  } catch {
    return undefined;
  }
}

/** Save a new document as the apps would (their mapper), plus the server-only columns. "exists" when it's there already. */
async function saveNewDoc(doc: SalesDoc, extra: Rec = {}): Promise<SalesDoc | "exists"> {
  const remote = { ...toRemote("salesDocs", doc as unknown as Rec), ...extra };
  delete remote.number;
  delete remote.number_seq;
  const inserted = await insertNew("sales_documents", [remote]);
  return inserted[0] ? (toLocal("salesDocs", inserted[0]) as unknown as SalesDoc) : "exists";
}

/** The job is approved and the options the client picked are on (only while it's still an estimate). */
async function approveJob(job: Job, chosen: string[] | null, optionalKeys: string[]): Promise<void> {
  if (job.project.status !== "estimate") return;
  const now = new Date().toISOString();
  if (optionalKeys.length) {
    const have = (await rows(`/rest/v1/estimate_lines?project_id=eq.${enc(job.project.id)}&deleted=eq.false&select=id,key,updated_at&limit=2000`)).filter((r) =>
      optionalKeys.includes(String(r.key)),
    );
    const picked = new Set(chosen ?? []);
    for (const key of optionalKeys) {
      const include = picked.has(key);
      // The row the estimate uses for the key is the newest one (buildEstimate); otherwise a new one with the app's id.
      const newest = have.filter((r) => r.key === key).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
      if (newest) {
        await patch("estimate_lines", `id=eq.${enc(String(newest.id))}`, { include, updated_at: editStampAfter(String(newest.updated_at), now) });
      } else {
        const line: EstimateLine = { id: estimateLineId(job.project.id, key), projectId: job.project.id, key, include, updatedAt: now } as EstimateLine;
        await insertNew("estimate_lines", [toRemote("estimateLines", line as unknown as Rec)]);
      }
    }
  }
  await patch("projects", `id=eq.${enc(job.project.id)}&deleted=eq.false&status=eq.estimate`, {
    status: "approved",
    updated_at: editStampAfter(job.project.updatedAt, now),
  });
}

// ---------------------------------------------------------------- notifications

async function shortHash(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface NotifyInput {
  owner: string;
  projectId: string;
  kind: ApprovalKind;
  ref: string;
  params: Rec;
}

/** One row per office person (once per answer), then a phone banner to the people who just got a new one. */
export async function notifyOffice(n: NotifyInput): Promise<{ notified: number; pushed: number }> {
  const people = (await rpc<unknown[]>("office_recipients", { p_owner: n.owner })).map((v) => (typeof v === "string" ? v : String((v as Rec)?.office_recipients ?? ""))).filter(Boolean);
  if (!people.length) return { notified: 0, pushed: 0 };
  const fresh = await insertNew(
    "notifications",
    people.map((user_id) => ({ user_id, project_id: n.projectId, kind: n.kind, ref: n.ref, params: n.params })),
    "user_id,kind,ref",
  );
  const to = fresh.map((r) => String(r.user_id));
  const who = String(n.params.client || n.params.signer || "") || "The client";
  const what = String(n.params.number || n.params.title || "") || "Quote";
  const approved = n.kind === "client_approved";
  const pushed = await pushToUsers(to, {
    titleKey: approved ? "Client approved" : "Client declined",
    // Says a deposit invoice is waiting only when one was drafted.
    bodyKey: !approved ? "%1$@ declined %2$@." : n.params.invoiceId ? "%1$@ approved %2$@. The job is approved and the deposit invoice is drafted." : "%1$@ approved %2$@.",
    bodyArgs: [who, what],
    data: { projectId: n.projectId, kind: n.kind },
    // Never the link token itself (a proposal's id is its client link): a hash of it.
    collapseId: await shortHash(`${n.kind}:${n.ref}`),
  });
  return { notified: to.length, pushed };
}

// ---------------------------------------------------------------- proposals (/p)

interface ProposalRec extends ApprovedProposal {
  owner_id: string;
  project_id: string;
  status: string;
  approval_processed_at: string | null;
}

const stamp = (table: "proposals" | "sales_documents", id: string) =>
  patch(table, `id=eq.${enc(id)}&approval_processed_at=is.null`, { approval_processed_at: new Date().toISOString() });

export async function processProposal(id: string): Promise<ApprovalResult> {
  if (!serviceConfigured()) return { status: "skipped", reason: "not_configured" };
  try {
    const p = (await rows(
      `/rest/v1/proposals?id=eq.${enc(id)}&select=id,owner_id,project_id,snapshot,status,client_name,signature,chosen_options,accepted_total,client_note,responded_at,payment_method,approval_processed_at`,
    ))[0] as unknown as ProposalRec | undefined;
    if (!p) return { status: "not_found" };
    if (p.approval_processed_at) return { status: "skipped", reason: "done" };
    if (p.status !== "accepted" && p.status !== "declined") return { status: "skipped", reason: "not_answered" };
    const snap = (p.snapshot ?? {}) as ProposalSnapshot;
    // Plan reviews (approve the device layout) aren't quotes: nothing to make.
    if (snap.kind === "review" || !p.responded_at || p.responded_at < AUTO_DEPOSIT_SINCE) {
      await stamp("proposals", p.id);
      return { status: "skipped", reason: "not_a_new_quote_answer" };
    }
    const job = await loadJob(p.project_id);
    if (!job) {
      await stamp("proposals", p.id);
      return { status: "skipped", reason: "no_job" };
    }
    const result: ApprovalResult = { status: "done" };
    const params: Rec = {
      client: snap.client?.name || "",
      signer: p.client_name || "",
      title: snap.title || "",
      total: p.accepted_total,
      currency: snap.currency || "USD",
      paymentMethod: p.payment_method ?? null,
      proposalId: p.id,
    };
    if (p.status === "accepted" && job.canWrite) {
      const settings = await companySettings(job.owner);
      let docs = await jobDocs(job.project.id);
      const quoteId = proposalQuoteId(p.id);
      let quote = docs.find((d) => d.id === quoteId) ?? docs.find((d) => d.kind === "quote" && !d.deleted && d.options?.approval?.proposalId === p.id) ?? null;
      if (!docs.some((d) => d.id === quoteId) && approvalNeedsQuote(docs, p)) {
        const now = new Date().toISOString();
        const base = newDocument({ id: quoteId, kind: "quote", project: job.project, settings, now, day: today() });
        const built = quoteFromProposal(base, p, await catalogOf(job.owner));
        const saved = await saveNewDoc(
          { ...built, paymentMethod: (p.payment_method as SalesDoc["paymentMethod"]) ?? null } as SalesDoc,
          // The quote is the answer itself: the backstop must not take it for a second one.
          { approval_processed_at: now },
        );
        docs = await jobDocs(job.project.id);
        quote = docs.find((d) => d.id === quoteId) ?? (saved === "exists" ? null : saved);
      }
      if (quote && !quote.deleted && quote.options?.officeApproval && !quote.signature && p.status === "accepted") {
        // The office marked the link approved before the client signed it: the signature joins that quote (its lines
        // stay as the office approved them).
        const approval = {
          ...(quote.options.approval ?? {}),
          source: "proposal" as const,
          proposalId: p.id,
          signerName: p.client_name,
          respondedAt: p.responded_at,
          signature: p.signature,
          chosenOptions: p.chosen_options ?? quote.options.approval?.chosenOptions ?? [],
          clientNote: p.client_note,
          total: p.accepted_total,
          ...(p.payment_method ? { paymentMethod: p.payment_method } : {}),
        };
        const options = { ...quote.options, approval };
        await patch("sales_documents", `id=eq.${enc(quote.id)}&signature=is.null`, {
          signer_name: p.client_name,
          signature: p.signature,
          responded_at: p.responded_at,
          client_note: p.client_note,
          ...(p.payment_method ? { payment_method: p.payment_method } : {}),
          options,
          updated_at: new Date().toISOString(),
          // The signature is this link's answer (handled here): the backstop must not take it for a second one.
          approval_processed_at: new Date().toISOString(),
        });
        quote = { ...quote, signerName: p.client_name, signature: p.signature, respondedAt: p.responded_at, options };
      }
      if (quote && !quote.deleted) {
        result.quoteId = quote.id;
        params.quoteId = quote.id;
        params.number = quote.number ?? "";
        const inv = await draftDeposit(quote, docs, settings);
        if (inv) params.invoiceId = result.invoiceId = inv;
      }
      const optional = (snap.lines ?? []).filter((l) => l.optional).map((l) => l.key);
      await approveJob(job, p.chosen_options, optional);
    }
    const n = await notifyOffice({ owner: job.owner, projectId: job.project.id, kind: p.status === "accepted" ? "client_approved" : "client_declined", ref: `p:${p.id}`, params });
    Object.assign(result, n);
    await stamp("proposals", p.id);
    return result;
  } catch (e) {
    console.error("[approvals] proposal", (e as Error).message);
    return { status: "failed", reason: (e as Error).message };
  }
}

/** The deposit invoice for an approved quote (a draft), once. Its id, when there is one now. */
async function draftDeposit(quote: SalesDoc, docs: SalesDoc[], settings: DocumentSettings): Promise<string | null> {
  const draft = autoDepositFor(quote, docs, { now: new Date().toISOString(), day: today(), settings });
  if (!draft) {
    const made = docs.find((d) => d.kind === "invoice" && d.convertedFrom === quote.id && !d.deleted);
    return made?.id ?? null;
  }
  // Made before (and maybe deleted since): never again.
  if (docs.some((d) => d.id === draft.id)) return null;
  await saveNewDoc(draft);
  return draft.id;
}

// ---------------------------------------------------------------- quotes (/d)

export async function processDocument(id: string): Promise<ApprovalResult> {
  if (!serviceConfigured()) return { status: "skipped", reason: "not_configured" };
  try {
    const raw = (await rows(`/rest/v1/sales_documents?id=eq.${enc(id)}&select=${selectColumns("salesDocs")},approval_processed_at`))[0];
    if (!raw) return { status: "not_found" };
    if (raw.approval_processed_at) return { status: "skipped", reason: "done" };
    const quote = toLocal("salesDocs", raw) as unknown as SalesDoc;
    if (quote.kind !== "quote" || quote.deleted || (quote.status !== "accepted" && quote.status !== "declined")) return { status: "skipped", reason: "not_answered" };
    // Marked by hand in the office (no client answer), or answered before this existed.
    if (!quote.respondedAt || quote.respondedAt < AUTO_DEPOSIT_SINCE) {
      await stamp("sales_documents", quote.id);
      return { status: "skipped", reason: "not_a_new_quote_answer" };
    }
    const job = await loadJob(quote.projectId);
    if (!job) {
      await stamp("sales_documents", quote.id);
      return { status: "skipped", reason: "no_job" };
    }
    const result: ApprovalResult = { status: "done", quoteId: quote.id };
    const params: Rec = {
      client: quote.client?.company || quote.client?.name || "",
      signer: quote.signerName || "",
      title: quote.title || "",
      number: quote.number || "",
      total: quote.total,
      currency: quote.currency,
      paymentMethod: quote.paymentMethod ?? null,
      quoteId: quote.id,
    };
    if (quote.status === "accepted" && job.canWrite) {
      const [settings, docs] = await Promise.all([companySettings(job.owner), jobDocs(job.project.id)]);
      const inv = await draftDeposit(quote, docs, settings);
      if (inv) params.invoiceId = result.invoiceId = inv;
      await approveJob(job, null, []);
    }
    const n = await notifyOffice({ owner: job.owner, projectId: job.project.id, kind: quote.status === "accepted" ? "client_approved" : "client_declined", ref: `d:${quote.id}`, params });
    Object.assign(result, n);
    await stamp("sales_documents", quote.id);
    return result;
  } catch (e) {
    console.error("[approvals] quote", (e as Error).message);
    return { status: "failed", reason: (e as Error).message };
  }
}

/** The quote a client link (/d token) belongs to. */
export async function documentIdForLink(token: string): Promise<string | null> {
  try {
    const l = (await rows(`/rest/v1/document_links?id=eq.${enc(token)}&select=document_id`))[0];
    return typeof l?.document_id === "string" ? l.document_id : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the backstop

/** Every answer since the feature that isn't finished (a page closed too early, a failed run). */
export async function processPending(limit = 25): Promise<{ proposals: ApprovalResult[]; quotes: ApprovalResult[] }> {
  const since = enc(AUTO_DEPOSIT_SINCE);
  const [ps, ds] = await Promise.all([
    rows(`/rest/v1/proposals?approval_processed_at=is.null&status=in.(accepted,declined)&responded_at=gte.${since}&select=id&order=responded_at.asc&limit=${limit}`),
    rows(
      `/rest/v1/sales_documents?approval_processed_at=is.null&kind=eq.quote&deleted=eq.false&status=in.(accepted,declined)&responded_at=gte.${since}&select=id&order=responded_at.asc&limit=${limit}`,
    ),
  ]);
  const proposals: ApprovalResult[] = [];
  for (const r of ps) proposals.push(await processProposal(String(r.id)));
  const quotes: ApprovalResult[] = [];
  for (const r of ds) quotes.push(await processDocument(String(r.id)));
  return { proposals, quotes };
}
