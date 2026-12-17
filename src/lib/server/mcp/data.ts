// What the Claude connector reads and writes (server-only), always through PostgREST with the anon key and the
// signed-in person's own access token, so row-level security decides everything: which company's jobs they see,
// prices for the office only, and the lapsed-company write lock. Never the service role.
//
// Rows come back in the database's shape and go through the same mappers the apps' sync uses (src/lib/syncMap.ts),
// prices included (the base rows store them blank; the office-only price tables hold them), and the catalog is put
// together the way a device's is (src/lib/db.ts ensureSeeded + sync pull), so the estimate built here is the one the
// app shows.
import { DEFAULT_SETTINGS, seedCatalog } from "@/lib/catalog";
import { normalizeDocSettings } from "@/lib/documents";
import { applyPricingSection, applyTakeoffSection, sectionValue } from "@/lib/pricingPrefs";
import { isCompanyCatalogRow, keepLocalPrices, mergePriceRow, priceSelectColumns, priceSpecFor, selectColumns, TABLES, toLocal } from "@/lib/syncMap";
import { builtInAdditions } from "@/lib/trades";
import type { SyncTable } from "@/lib/db";
import type { Closet, DeviceType, DocumentSettings, EstimateLine, Marker, PricingSettings, Product, Project, Run, SalesDoc, Sheet } from "@/lib/types";

type Rec = Record<string, unknown>;

/** A tool-facing failure: the text is shown to the person in Claude as is. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "no_access" | "office_only" | "read_only" | "invalid" | "upstream" = "upstream",
  ) {
    super(message);
  }
}

/** The database refused a write because the company's subscription lapsed (job_write_guard; older text said PinPlan). */
export function isLapsedError(text: string): boolean {
  return /subscription (?:inactive|has lapsed)/i.test(text);
}

const PAGE = 1000;
/** No job is bigger than this many rows of one kind; past it the answer would be cut, so refuse instead. */
const MAX_PAGES = 50;

/** A live job, as search and company-wide lists show it. */
export interface JobRef {
  id: string;
  client: string;
  email: string;
  phone: string;
  address: string;
  status: string;
  labels: string[];
  updatedAt: string;
}

/** The columns a read asks for, without the remote columns in `omit`. */
export function columnsWithout(table: SyncTable, omit: string[]): string {
  if (!omit.length) return selectColumns(table);
  const skip = new Set(omit);
  return selectColumns(table)
    .split(",")
    .filter((c) => !skip.has(c))
    .join(",");
}

export interface DataOptions {
  supabaseUrl: string;
  anonKey: string;
  token: string;
  fetchImpl?: typeof fetch;
}

/** Quote a value for a PostgREST in.(…) list. */
const quoted = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
export const inList = (ids: string[]) => encodeURIComponent(`in.(${ids.map(quoted).join(",")})`);
const enc = encodeURIComponent;

export class McpData {
  private readonly f: typeof fetch;
  constructor(private readonly o: DataOptions) {
    this.f = o.fetchImpl ?? fetch;
  }

  /** One request as the caller. */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { apikey: this.o.anonKey, Authorization: `Bearer ${this.o.token}`, Accept: "application/json", ...Object.fromEntries(new Headers(init.headers).entries()) };
    try {
      return await this.f(`${this.o.supabaseUrl}${path}`, { ...init, headers, cache: "no-store", signal: init.signal ?? AbortSignal.timeout(15_000) });
    } catch {
      throw new ToolError("Northpin's database didn't answer. Try again in a minute.");
    }
  }

  /** Rows of one GET (no paging): for lookups known to be small. */
  async rows(path: string, what: string): Promise<Rec[]> {
    const r = await this.request(path);
    if (!r.ok) throw new ToolError(`Couldn't read the ${what} (${r.status}).`);
    const v = (await r.json()) as unknown;
    return Array.isArray(v) ? (v as Rec[]) : [];
  }

  /** Every row of a query, page by page (the database answers at most ~1000 rows at a time). Needs a stable order. */
  async all(path: string, what: string): Promise<Rec[]> {
    const out: Rec[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await this.rows(`${path}&limit=${PAGE}&offset=${page * PAGE}`, what);
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
    throw new ToolError(`This job has more ${what} than the connector can read at once. Open it in the Northpin app instead.`);
  }

  async rpc<T>(name: string, body: Rec = {}): Promise<T> {
    const r = await this.request(`/rest/v1/rpc/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new ToolError(`Couldn't check your account (${r.status}).`);
    return (await r.json()) as T;
  }

  /** The caller's team role, or null when they work alone (no team). Throws when it can't be told: fail closed. */
  async role(userId: string): Promise<"owner" | "admin" | "tech" | null> {
    const r = await this.request(`/rest/v1/team_members?select=role&user_id=eq.${enc(userId)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new ToolError(`Couldn't check your role on the team (${r.status}).`);
    const role = ((await r.json()) as { role?: string }[])[0]?.role;
    return role === "owner" || role === "admin" || role === "tech" ? role : null;
  }

  /** The company whose catalog and settings the caller uses (their team's owner, or themselves). */
  async billingOwner(): Promise<string | null> {
    const v = await this.rpc<unknown>("my_billing_owner");
    return typeof v === "string" && v ? v : null;
  }

  /** The caller's company name (company_settings: RLS shows only their own row). */
  async companyName(): Promise<string | null> {
    try {
      const rows = await this.rows(`/rest/v1/company_settings?select=business_name&limit=1`, "company settings");
      const n = rows[0]?.business_name;
      return typeof n === "string" && n.trim() ? n.trim() : null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- jobs

  async project(id: string): Promise<Project | null> {
    const rows = await this.rows(`/rest/v1/projects?id=eq.${enc(id)}&deleted=eq.false&select=${selectColumns("projects")},owner_id`, "job");
    if (!rows[0]) return null;
    return keepLocalPrices("projects", toLocal("projects", rows[0]), undefined) as unknown as Project;
  }

  async projects(opts: { search?: string; status?: string; limit: number }): Promise<(Project & { ownerId?: string })[]> {
    let q = `/rest/v1/projects?deleted=eq.false&select=${selectColumns("projects")}&order=updated_at.desc,id.asc&limit=${opts.limit}`;
    if (opts.status) q += `&status=eq.${enc(opts.status)}`;
    const term = searchTerm(opts.search);
    if (term) q += `&or=${enc(`(client_name.ilike.*${term}*,address.ilike.*${term}*,client_email.ilike.*${term}*)`)}`;
    return (await this.rows(q, "jobs")).map((r) => keepLocalPrices("projects", toLocal("projects", r), undefined) as unknown as Project);
  }

  /** Placed devices per job (count pins count as their count; deleted floors don't count), as the takeoff counts them. */
  async deviceCounts(projectIds: string[]): Promise<Map<string, number>> {
    const out = new Map(projectIds.map((id) => [id, 0]));
    if (!projectIds.length) return out;
    const ids = inList(projectIds);
    const sheets = await this.all(`/rest/v1/sheets?project_id=${ids}&deleted=eq.false&select=id&order=id.asc`, "floors");
    const live = new Set(sheets.map((s) => s.id));
    const markers = await this.all(`/rest/v1/markers?project_id=${ids}&deleted=eq.false&select=project_id,sheet_id,count&order=id.asc`, "devices");
    for (const m of markers) {
      if (!live.has(m.sheet_id)) continue;
      const pid = String(m.project_id);
      const n = typeof m.count === "number" && m.count >= 2 ? Math.min(9999, Math.floor(m.count)) : 1;
      out.set(pid, (out.get(pid) ?? 0) + n);
    }
    return out;
  }

  private async childRows<T>(table: SyncTable, projectId: string, what: string): Promise<T[]> {
    const remote = { sheets: "sheets", markers: "markers", runs: "runs", closets: "closets", estimateLines: "estimate_lines" }[table as string];
    if (!remote) throw new Error(`no child table ${table}`);
    const rows = await this.all(`/rest/v1/${remote}?project_id=eq.${enc(projectId)}&select=${selectColumns(table)}&order=id.asc`, what);
    return rows.map((r) => toLocal(table, r) as unknown as T);
  }

  /** What the takeoff is built from (rows as a device keeps them, deleted ones included: the takeoff skips those). */
  async plan(projectId: string): Promise<{ sheets: Sheet[]; markers: Marker[]; runs: Run[]; closets: Closet[] }> {
    const [sheets, markers, runs, closets] = await Promise.all([
      this.childRows<Sheet>("sheets", projectId, "floors"),
      this.childRows<Marker>("markers", projectId, "devices"),
      this.childRows<Run>("runs", projectId, "runs"),
      this.childRows<Closet>("closets", projectId, "closets"),
    ]);
    return { sheets, markers, runs, closets };
  }

  async estimateLines(projectId: string): Promise<EstimateLine[]> {
    return this.childRows<EstimateLine>("estimateLines", projectId, "pricing overrides");
  }

  /** The job's office-only pricing (project_finance) put on the job, as a device's price pull does. */
  /** The job's own pricing row (project_finance): its pricing settings and stamp, or null when it has none yet. */
  async financeRow(projectId: string): Promise<{ pricing: Rec | null; updatedAt: string | null } | null> {
    const rows = await this.rows(`/rest/v1/project_finance?project_id=eq.${enc(projectId)}&select=pricing,updated_at`, "job pricing");
    if (!rows[0]) return null;
    return { pricing: rows[0].pricing && typeof rows[0].pricing === "object" ? (rows[0].pricing as Rec) : null, updatedAt: typeof rows[0].updated_at === "string" ? rows[0].updated_at : null };
  }

  /** Write the job's pricing settings (as the app's "Adjust pricing" does); only pricing and the stamp are sent. */
  async setJobPricing(projectId: string, pricing: Rec, updatedAt: string): Promise<Rec | null> {
    const r = await this.request(`/rest/v1/project_finance?on_conflict=project_id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ project_id: projectId, pricing, updated_at: updatedAt }),
    });
    if (!r.ok) throw await writeError(r, "pricing");
    const v = (await r.json().catch(() => [])) as unknown;
    return Array.isArray(v) && v[0] ? (v[0] as Rec) : null;
  }

  async withFinance(project: Project): Promise<Project> {
    const spec = priceSpecFor("projects")!;
    const rows = await this.rows(`/rest/v1/${spec.remote}?project_id=eq.${enc(project.id)}&select=${priceSelectColumns(spec)}`, "job pricing");
    if (!rows[0]) return project;
    return (mergePriceRow(spec, project as unknown as Rec, rows[0], { pending: false, billingOwner: null }) ?? project) as unknown as Project;
  }

  // ---------------------------------------------------------------- catalog and settings (office)

  /** The company's device types and products with their prices, as a device that synced has them. */
  /** `withPrices: false` (technicians, device names only): the office-only price tables aren't asked for. */
  async catalog(owner: string, withPrices = true): Promise<{ catalog: DeviceType[]; products: Product[] }> {
    const none = Promise.resolve([] as Rec[]);
    const [typeRows, typePrices, productRows, productPrices] = await Promise.all([
      this.all(`/rest/v1/device_types?owner_id=eq.${enc(owner)}&select=${selectColumns("deviceTypes")}&order=id.asc`, "device types"),
      withPrices ? this.all(`/rest/v1/${priceSpecFor("deviceTypes")!.remote}?owner_id=eq.${enc(owner)}&select=${priceSelectColumns(priceSpecFor("deviceTypes")!)}&order=device_type_id.asc`, "prices") : none,
      this.all(`/rest/v1/products?owner_id=eq.${enc(owner)}&select=${selectColumns("products")}&order=id.asc`, "products"),
      withPrices ? this.all(`/rest/v1/${priceSpecFor("products")!.remote}?owner_id=eq.${enc(owner)}&select=${priceSelectColumns(priceSpecFor("products")!)}&order=product_id.asc`, "product prices") : none,
    ]);
    return assembleCatalog({ owner, typeRows, typePrices, productRows, productPrices });
  }

  /** Pricing settings and invoicing settings for the company (document_settings is office-only). */
  async settings(): Promise<{ pricing: PricingSettings; documents: DocumentSettings }> {
    const [docRows, companyRows] = await Promise.all([
      this.rows(`/rest/v1/document_settings?select=config,preferences&limit=1`, "invoicing settings"),
      this.rows(`/rest/v1/company_settings?select=preferences&limit=1`, "company settings"),
    ]);
    return assembleSettings(docRows[0] ?? null, companyRows[0] ?? null);
  }

  // ---------------------------------------------------------------- documents (office)

  async quotes(opts: { projectId?: string; status?: string; limit: number }): Promise<SalesDoc[]> {
    let q = `/rest/v1/sales_documents?kind=eq.quote&deleted=eq.false&select=${selectColumns("salesDocs")}&order=updated_at.desc,id.asc&limit=${opts.limit}`;
    if (opts.projectId) q += `&project_id=eq.${enc(opts.projectId)}`;
    if (opts.status) q += `&status=eq.${enc(opts.status)}`;
    return (await this.rows(q, "quotes")).map((r) => toLocal("salesDocs", r) as unknown as SalesDoc);
  }

  /**
   * A document by id with its stored updated_at exactly as the database gives it (microseconds included: the app's
   * copy is rounded to milliseconds), for a write that only lands when nobody changed the row meanwhile.
   */
  async documentForEdit(id: string): Promise<{ doc: SalesDoc; stamp: string } | null> {
    const rows = await this.rows(`/rest/v1/sales_documents?id=eq.${enc(id)}&select=${selectColumns("salesDocs")}`, "document");
    if (!rows[0]) return null;
    return { doc: toLocal("salesDocs", rows[0]) as unknown as SalesDoc, stamp: String(rows[0].updated_at ?? "") };
  }

  /** A document by id, deleted ones included (the caller decides), or null when the caller can't see it. */
  async document(id: string): Promise<(SalesDoc & { ownerId?: string }) | null> {
    const rows = await this.rows(`/rest/v1/sales_documents?id=eq.${enc(id)}&select=${selectColumns("salesDocs")},owner_id`, "document");
    if (!rows[0]) return null;
    return { ...(toLocal("salesDocs", rows[0]) as unknown as SalesDoc), ownerId: typeof rows[0].owner_id === "string" ? rows[0].owner_id : undefined };
  }

  // ---------------------------------------------------------------- plans (pins on floors)

  /** The job's floors (plan sheets) that aren't deleted, in the app's order, with where the image is stored. */
  async liveSheets(projectId: string): Promise<(Sheet & { imagePath: string | null })[]> {
    const rows = await this.all(`/rest/v1/sheets?project_id=eq.${enc(projectId)}&deleted=eq.false&select=${selectColumns("sheets")}&order=id.asc`, "floors");
    return rows
      .map((r) => ({ ...(toLocal("sheets", r) as unknown as Sheet), imagePath: typeof r.image_path === "string" && r.image_path ? r.image_path : null }))
      .filter((s) => !s.deleted)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  }

  /** The job's devices that aren't deleted (every floor). */
  async liveMarkers(projectId: string): Promise<Marker[]> {
    const rows = await this.all(`/rest/v1/markers?project_id=eq.${enc(projectId)}&deleted=eq.false&select=${selectColumns("markers")}&order=id.asc`, "devices");
    return rows.map((r) => toLocal("markers", r) as unknown as Marker).filter((m) => !m.deleted);
  }

  /** Devices by id, deleted ones included (the caller decides), whatever job they're on. */
  async markersByIds(ids: string[]): Promise<Marker[]> {
    if (!ids.length) return [];
    const rows = await this.rows(`/rest/v1/markers?id=${inList(ids)}&select=${selectColumns("markers")}`, "devices");
    return rows.map((r) => toLocal("markers", r) as unknown as Marker);
  }

  async liveClosets(projectId: string): Promise<Closet[]> {
    const rows = await this.all(`/rest/v1/closets?project_id=eq.${enc(projectId)}&deleted=eq.false&select=${selectColumns("closets")}&order=id.asc`, "closets");
    return rows.map((r) => toLocal("closets", r) as unknown as Closet).filter((c) => !c.deleted);
  }

  /** Every live run attached to these devices (home runs and any other run with marker_id), as deleteMarkers finds them. */
  async runsOfMarkers(projectId: string, markerIds: string[]): Promise<Run[]> {
    if (!markerIds.length) return [];
    const rows = await this.rows(`/rest/v1/runs?project_id=eq.${enc(projectId)}&marker_id=${inList(markerIds)}&deleted=eq.false&select=${selectColumns("runs")}&order=id.asc`, "runs");
    return rows.map((r) => toLocal("runs", r) as unknown as Run).filter((r) => !r.deleted);
  }

  /** The home-run lines attached to these devices (wire runs with marker_id). */
  async homeRuns(projectId: string, markerIds: string[]): Promise<Run[]> {
    if (!markerIds.length) return [];
    const rows = await this.rows(`/rest/v1/runs?project_id=eq.${enc(projectId)}&marker_id=${inList(markerIds)}&kind=eq.wire&deleted=eq.false&select=${selectColumns("runs")}`, "home runs");
    return rows.map((r) => toLocal("runs", r) as unknown as Run).filter((r) => !r.deleted);
  }

  // ---------------------------------------------------------------- any job's rows (field docs, money)

  /** Rows of a page of a query plus the total the database counted (`Prefer: count=exact` → Content-Range). */
  async page(path: string, what: string): Promise<{ rows: Rec[]; total: number | null }> {
    const r = await this.request(path, { headers: { Prefer: "count=exact" } });
    if (!r.ok) throw new ToolError(`Couldn't read the ${what} (${r.status}).`);
    const v = (await r.json()) as unknown;
    const rows = Array.isArray(v) ? (v as Rec[]) : [];
    const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
    return { rows, total: Number.isFinite(total) ? total : null };
  }

  /**
   * A job's rows of one synced table that aren't deleted, every page, mapped to the app's shape. `omit`: remote
   * columns never read (link secrets, signatures, frozen client views).
   */
  async jobRows<T>(table: SyncTable, projectId: string, what: string, omit: string[] = []): Promise<T[]> {
    const rows = await this.all(`/rest/v1/${TABLES[table].remote}?project_id=eq.${enc(projectId)}&deleted=eq.false&select=${columnsWithout(table, omit)}&order=id.asc`, what);
    return rows.map((r) => toLocal(table, r) as unknown as T & { deleted?: boolean }).filter((r) => !r.deleted);
  }

  /** One row of a synced table by id (deleted ones included: the caller decides), with its job id. */
  async rowById<T>(table: SyncTable, id: string, what: string, omit: string[] = []): Promise<(T & { projectId: string; deleted?: boolean }) | null> {
    const rows = await this.rows(`/rest/v1/${TABLES[table].remote}?id=eq.${enc(id)}&select=${columnsWithout(table, omit)}&limit=1`, what);
    return rows[0] ? (toLocal(table, rows[0]) as unknown as T & { projectId: string; deleted?: boolean }) : null;
  }

  /**
   * Rows of one synced table across every job the caller can see (RLS), not deleted, not on a deleted job; `filter` is
   * extra PostgREST conditions. Every page (company-wide lists are filtered and paged by the caller).
   */
  async companyRows<T>(table: SyncTable, filter: string, what: string, omit: string[] = []): Promise<T[]> {
    const gone = await this.deletedJobIds();
    // A few deleted jobs are left out by the query; a long list would make the address too long, so then only below.
    const notGone = gone.length && gone.length <= 100 ? `&project_id=not.${inList(gone)}` : "";
    const rows = await this.all(`/rest/v1/${TABLES[table].remote}?deleted=eq.false${notGone}${filter}&select=${columnsWithout(table, omit)}&order=id.asc`, what);
    const goneSet = new Set(gone);
    return rows.map((r) => toLocal(table, r) as unknown as T & { projectId: string; deleted?: boolean }).filter((r) => !r.deleted && !goneSet.has(r.projectId));
  }

  private gone: Promise<string[]> | null = null;
  /** Jobs that were deleted (their rows stay readable under RLS, so lists leave them out). Asked once per request. */
  deletedJobIds(): Promise<string[]> {
    this.gone ??= this.all(`/rest/v1/projects?deleted=eq.true&select=id&order=id.asc`, "jobs").then((rows) => rows.map((r) => String(r.id)));
    return this.gone;
  }

  private jobIndex: Promise<Map<string, JobRef>> | null = null;
  /** Every live job the caller can see: id → client, address, status, labels (for search and company-wide lists). */
  jobs(): Promise<Map<string, JobRef>> {
    this.jobIndex ??= this.all(`/rest/v1/projects?deleted=eq.false&select=id,client_name,client_email,client_phone,address,status,labels,updated_at&order=id.asc`, "jobs").then(
      (rows) =>
        new Map(
          rows.map((r) => [
            String(r.id),
            {
              id: String(r.id),
              client: typeof r.client_name === "string" ? r.client_name : "",
              email: typeof r.client_email === "string" ? r.client_email : "",
              phone: typeof r.client_phone === "string" ? r.client_phone : "",
              address: typeof r.address === "string" ? r.address : "",
              status: String(r.status ?? "estimate"),
              labels: Array.isArray(r.labels) ? r.labels.filter((x): x is string => typeof x === "string") : [],
              updatedAt: String(r.updated_at ?? ""),
            },
          ]),
        ),
    );
    return this.jobIndex;
  }

  /** The caller's team (name, trades) and its members (names, roles, emails), or null when they work alone. */
  async team(): Promise<{ name: string; trades: string[]; members: { userId: string; role: string; name: string; email: string | null }[] } | null> {
    const teams = await this.rows(`/rest/v1/teams?select=id,name,trades&limit=1`, "team");
    if (!teams[0]) return null;
    const members = await this.rows(`/rest/v1/team_members?team_id=eq.${enc(String(teams[0].id))}&select=user_id,role,name,email&order=created_at.asc`, "team members");
    return {
      name: typeof teams[0].name === "string" ? teams[0].name : "",
      trades: Array.isArray(teams[0].trades) ? teams[0].trades.filter((x): x is string => typeof x === "string") : [],
      members: members.map((m) => ({ userId: String(m.user_id), role: String(m.role), name: typeof m.name === "string" ? m.name : "", email: typeof m.email === "string" ? m.email : null })),
    };
  }

  /** The company's business details and shared preferences (company_settings: everyone on the team reads it). */
  async company(): Promise<Rec | null> {
    const rows = await this.rows(`/rest/v1/company_settings?select=business_name,phone,email,website,address,preferences&limit=1`, "company settings");
    return rows[0] ?? null;
  }

  /** A file from the `plans` bucket (plans, photos, poster frames), read as the caller. See planImage. */
  storedImage(path: string, maxBytes: number) {
    return this.planImage(path, maxBytes);
  }

  /** Insert rows unless rows with their ids are there already (never overwrites, never brings a deleted row back). */
  async insertIfAbsent(remote: "markers" | "tasks" | "job_logs", rows: Rec[], what: string): Promise<void> {
    if (!rows.length) return;
    const r = await this.request(`/rest/v1/${remote}?on_conflict=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(rows),
    });
    if (r.ok) return;
    throw await writeError(r, what);
  }

  /** Change some columns of the rows matching `filter` (PostgREST query, e.g. id=eq.x&project_id=eq.y); the rows as stored after. */
  async patch(remote: "markers" | "runs" | "projects" | "sales_documents", filter: string, body: Rec, what: string): Promise<Rec[]> {
    const r = await this.request(`/rest/v1/${remote}?${filter}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw await writeError(r, what);
    const v = (await r.json().catch(() => [])) as unknown;
    return Array.isArray(v) ? (v as Rec[]) : [];
  }

  /**
   * Write whole rows as the app's sync pushes them (upsert on id, the newer copy wins by the stale-write guard); the
   * rows as stored after, so the caller can tell a row the database kept newer.
   */
  async upsert(remote: "estimate_lines", rows: Rec[], what: string): Promise<Rec[]> {
    if (!rows.length) return [];
    const r = await this.request(`/rest/v1/${remote}?on_conflict=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(rows),
    });
    if (!r.ok) throw await writeError(r, what);
    const v = (await r.json().catch(() => [])) as unknown;
    return Array.isArray(v) ? (v as Rec[]) : [];
  }

  /**
   * A plan image from the `plans` storage bucket, read as the caller (storage RLS: members of the job). `missing` when
   * it isn't stored (not uploaded yet), `too_big` past maxBytes (checked before and while reading).
   */
  async planImage(path: string, maxBytes: number): Promise<{ kind: "ok"; bytes: Uint8Array; mime: string } | { kind: "missing" } | { kind: "too_big"; size: number }> {
    const url = `${this.o.supabaseUrl}/storage/v1/object/authenticated/plans/${path.split("/").map(enc).join("/")}`;
    let r: Response;
    try {
      r = await this.f(url, { headers: { apikey: this.o.anonKey, Authorization: `Bearer ${this.o.token}`, Accept: "*/*" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ToolError("Northpin's file storage didn't answer. Try again in a minute.");
    }
    if (r.status === 400 || r.status === 404) return { kind: "missing" };
    if (!r.ok) throw new ToolError(`Couldn't read the image (${r.status}).`);
    const declared = Number(r.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await r.body?.cancel().catch(() => undefined);
      return { kind: "too_big", size: declared };
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > maxBytes) return { kind: "too_big", size: bytes.length };
    return { kind: "ok", bytes, mime: sniffImage(bytes) ?? (r.headers.get("content-type") ?? "").split(";")[0].trim() };
  }

  /** Insert a document unless one with its id is there already (never overwrites: a retry must not undo edits). */
  async insertDocumentIfAbsent(row: Rec): Promise<"inserted" | "exists"> {
    const r = await this.request(`/rest/v1/sales_documents?on_conflict=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(row),
    });
    if (r.ok) return r.status === 201 ? "inserted" : "exists";
    const text = await r.text().catch(() => "");
    if (isLapsedError(text)) throw new ToolError("This company's Northpin subscription has lapsed, so its jobs are read-only. The owner or an admin can restart it in Settings → Billing.", "read_only");
    if (r.status === 401 || r.status === 403 || /row-level security/i.test(text)) throw new ToolError("You can't add quotes to this job.", "no_access");
    if (r.status === 409) return "exists";
    throw new ToolError(`Couldn't save the quote (${r.status}).`);
  }
}

/** A refused write as a tool error: the lapsed-company lock, no access (RLS), or the status. */
async function writeError(r: Response, what: string): Promise<ToolError> {
  const text = await r.text().catch(() => "");
  if (isLapsedError(text)) return new ToolError("This company's Northpin subscription has lapsed, so its jobs are read-only. The owner or an admin can restart it in Settings → Billing.", "read_only");
  if (r.status === 401 || r.status === 403 || /row-level security/i.test(text)) return new ToolError(`You can't change ${what} on this job.`, "no_access");
  return new ToolError(`Couldn't save the ${what} (${r.status}).`);
}

/** JPEG / PNG / WebP / GIF from the first bytes (storage may label a plan image application/octet-stream). */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  return null;
}

/** Search text safe inside a PostgREST or=(…ilike.*…*) filter: no list or pattern syntax, at most 80 characters. */
export function searchTerm(s: string | undefined): string {
  return (s ?? "")
    .replace(/[,()*\\":%_]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/**
 * The catalog a device ends up with after a sync: the built-in device types (seedCatalog) with the company's own rows
 * over them by id (deleted ones too, as getCatalog keeps them), any built-in types added in later versions, and the
 * office's prices on top. Products: the company's live ones with their prices, sorted like getProducts.
 */
export function assembleCatalog(input: { owner: string; typeRows: Rec[]; typePrices: Rec[]; productRows: Rec[]; productPrices: Rec[] }): { catalog: DeviceType[]; products: Product[] } {
  const { owner } = input;
  const fromRemote = (table: "deviceTypes" | "products", raw: Rec): Rec => {
    const local = toLocal(table, raw);
    if (typeof raw.owner_id === "string") local.ownerId = raw.owner_id;
    return keepLocalPrices(table, local, undefined);
  };
  const types = new Map<string, Rec>(seedCatalog().map((d) => [d.id, d as unknown as Rec]));
  for (const raw of input.typeRows) if (isCompanyCatalogRow("deviceTypes", raw, owner)) types.set(String(raw.id), fromRemote("deviceTypes", raw));
  for (const d of builtInAdditions([...types.values()] as unknown as DeviceType[])) if (!types.has(d.id)) types.set(d.id, d as unknown as Rec);
  const typeSpec = priceSpecFor("deviceTypes")!;
  for (const raw of input.typePrices) {
    const id = String(raw.device_type_id);
    const merged = mergePriceRow(typeSpec, types.get(id), raw, { pending: false, billingOwner: owner });
    if (merged) types.set(id, merged);
  }
  const products = new Map<string, Rec>();
  for (const raw of input.productRows) if (isCompanyCatalogRow("products", raw, owner)) products.set(String(raw.id), fromRemote("products", raw));
  const productSpec = priceSpecFor("products")!;
  for (const raw of input.productPrices) {
    const id = String(raw.product_id);
    const merged = mergePriceRow(productSpec, products.get(id), raw, { pending: false, billingOwner: owner });
    if (merged) products.set(id, merged);
  }
  const catalog = ([...types.values()] as unknown as DeviceType[]).sort((a, b) => a.sort - b.sort);
  const productList = ([...products.values()] as unknown as Product[])
    .filter((p) => !p.deleted)
    .sort((a, b) => `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`));
  return { catalog, products: productList };
}

/** Company pricing (defaults ← office pricing section ← shared takeoff section) and invoicing settings. */
export function assembleSettings(docRow: Rec | null, companyRow: Rec | null): { pricing: PricingSettings; documents: DocumentSettings } {
  let pricing: PricingSettings = { ...DEFAULT_SETTINGS.pricing, wirePrices: { ...DEFAULT_SETTINGS.pricing.wirePrices } };
  const p = sectionValue(docRow?.preferences, "pricing");
  if (p !== undefined) pricing = applyPricingSection(pricing, p);
  const t = sectionValue(companyRow?.preferences, "takeoff");
  if (t !== undefined) pricing = applyTakeoffSection(pricing, t);
  // A device's getSettings keeps the built-in wire types' prices under the company's.
  pricing = { ...pricing, wirePrices: { ...DEFAULT_SETTINGS.pricing.wirePrices, ...pricing.wirePrices } };
  const config = docRow?.config && typeof docRow.config === "object" ? (docRow.config as Partial<DocumentSettings>) : null;
  return { pricing, documents: normalizeDocSettings(config, pricing.currency) };
}
