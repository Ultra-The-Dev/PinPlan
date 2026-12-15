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
import { isCompanyCatalogRow, keepLocalPrices, mergePriceRow, priceSelectColumns, priceSpecFor, selectColumns, toLocal } from "@/lib/syncMap";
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

  /** A document by id, deleted ones included (the caller decides), or null when the caller can't see it. */
  async document(id: string): Promise<(SalesDoc & { ownerId?: string }) | null> {
    const rows = await this.rows(`/rest/v1/sales_documents?id=eq.${enc(id)}&select=${selectColumns("salesDocs")},owner_id`, "document");
    if (!rows[0]) return null;
    return { ...(toLocal("salesDocs", rows[0]) as unknown as SalesDoc), ownerId: typeof rows[0].owner_id === "string" ? rows[0].owner_id : undefined };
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
