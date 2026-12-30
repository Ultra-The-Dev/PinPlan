// The connector's job tools (server-only): one search across the company, a job's details and health (get_job lives
// in tools.ts and calls jobDetails here), every pin with its details, the wiring (home runs per closet, cable types and
// lengths, LED runs), install progress, and the job's status. Everything is read as the person (RLS) and worked out with
// the app's own code: computeTakeoff, portSchedule, jobSummary, installProgress.
import { closetMeta, seedCatalog } from "@/lib/catalog";
import { projectEstimate } from "@/lib/estimate";
import { runLengthFt } from "@/lib/geometry";
import { installModeOf, issues, progress, progressTotals, statusOf } from "@/lib/installProgress";
import { jobSummary } from "@/lib/jobSummary";
import { markerQty } from "@/lib/markerCount";
import { markerCables, productIdFor, productTitle } from "@/lib/products";
import { resolveJobTab } from "@/lib/tabRoutes";
import { computeTakeoff } from "@/lib/takeoff";
import { encodeTaskFilter, OPEN_STATUSES } from "@/lib/tasks";
import { portSchedule } from "@/lib/wiring";
import type { Checklist, Closet, DeviceType, JobLog, Marker, PlanTask, Photo, Product, Project, ProjectStatus, Run, Sheet } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, roleOf, type McpContext } from "./context";
import { searchTerm, type JobRef } from "./data";
import { int, links, pageOf, ro, schemas, str, textMatches } from "./format";
import { editStampAfter, resolveFloor, resolveType } from "./pins";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;
const round1 = (v: number) => Math.round(v * 10) / 10;
const enc = encodeURIComponent;
const today = (ctx: McpContext) => ((ctx.now ?? (() => new Date()))()).toISOString().slice(0, 10);

/** Columns never read from photos for lists (the drawings over a photo can be long). */
export const PHOTO_OMIT = ["annotations"];

/** The device catalog without prices (built-in names when the company's can't be read). */
export async function namesCatalog(ctx: McpContext): Promise<{ catalog: DeviceType[]; products: Product[] }> {
  try {
    return await ctx.data.catalog(await companyOf(ctx), false);
  } catch {
    return { catalog: seedCatalog(), products: [] };
  }
}

const isOffice = async (ctx: McpContext) => (await roleOf(ctx)) !== "tech";

// ---------------------------------------------------------------- get_job (details and health)

/** The link the app's Job health card gives its next step (JobHealth.tsx nextHref), on today's tabs. */
function nextStepLink(site: string, jobId: string, next: { kind: string; tab: string }, office: boolean): string {
  const q = new URLSearchParams({ id: jobId, tab: next.tab });
  if (next.kind === "overdueTasks") q.set("tf", encodeTaskFilter({ due: "overdue" }));
  else if (next.kind === "tasksToday") q.set("tf", encodeTaskFilter({ due: "today", status: [...OPEN_STATUSES] }));
  else if (next.kind === "closeTasks") q.set("tf", encodeTaskFilter({ status: [...OPEN_STATUSES] }));
  else if (next.tab === "field") q.set("section", "checklists");
  return `${site}/project?${resolveJobTab(q, office).query}`;
}

/** Everything about a job a contractor asks about, besides the takeoff (tools.ts adds that). */
export async function jobDetails(project: Project, ctx: McpContext, plan: { sheets: Sheet[]; markers: Marker[]; runs: Run[]; closets: Closet[] }, cat: { catalog: DeviceType[]; products: Product[] }) {
  const office = await isOffice(ctx);
  const [photos, checklists, jobLogs, tasks, lastDoc, estimate] = await Promise.all([
    ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT),
    ctx.data.jobRows<Checklist>("checklists", project.id, "checklists"),
    ctx.data.jobRows<JobLog>("jobLogs", project.id, "daily logs"),
    ctx.data.jobRows<PlanTask>("tasks", project.id, "tasks"),
    // The client's company and billing address live on the quotes and invoices (office only).
    office ? ctx.data.rows(`/rest/v1/sales_documents?project_id=eq.${enc(project.id)}&deleted=eq.false&select=client&order=updated_at.desc&limit=1`, "documents").catch(() => []) : Promise.resolve([]),
    office ? officeEstimate(ctx, project, plan).catch(() => null) : Promise.resolve(null),
  ]);
  const day = today(ctx);
  // Devices and runs on a deleted floor don't count anywhere (as the takeoff leaves them out).
  const liveSheet = new Set(plan.sheets.filter((x) => !x.deleted).map((x) => x.id));
  const onLive = { sheets: plan.sheets, markers: plan.markers.filter((m) => liveSheet.has(m.sheetId)), runs: plan.runs.filter((r) => liveSheet.has(r.sheetId)) };
  const s = jobSummary({ project, ...onLive, photos, checklists, jobLogs, tasks, estimate, today: day, prices: office });
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));
  const sheetName = new Map(plan.sheets.filter((x) => !x.deleted).map((x) => [x.id, x.name || "Plan"]));
  const client = (lastDoc[0]?.client ?? {}) as { company?: string; billingAddress?: string; siteAddress?: string };
  return {
    job: {
      id: project.id,
      client: {
        name: project.clientName || null,
        email: project.clientEmail || null,
        phone: project.clientPhone || null,
        company: client.company || null,
        billing_address: client.billingAddress || null,
      },
      site_address: project.address || null,
      status: project.status,
      labels: project.labels?.length ? project.labels : null,
      notes: project.notes || null,
      location: project.lat != null && project.lng != null ? { lat: project.lat, lng: project.lng } : null,
      created: project.createdAt,
      updated: project.updatedAt,
      link: links.job(ctx.site, project.id),
    },
    products: Object.entries(project.productChoices ?? {})
      .map(([typeId, productId]) => {
        const p = cat.products.find((x) => x.id === productId);
        const d = typeById.get(typeId);
        return { type_id: typeId, type: d?.name ?? (typeId.startsWith("wire:") ? `Cable ${typeId.slice(5)}` : typeId), product_id: productId, product: p ? productTitle(p) : null };
      })
      .sort((a, b) => a.type.localeCompare(b.type)),
    closets: plan.closets
      .filter((c) => !c.deleted && sheetName.has(c.sheetId))
      .map((c) => ({ id: c.id, name: c.name || closetMeta(c.kind).name, kind: closetMeta(c.kind).name, floor: sheetName.get(c.sheetId), notes: c.notes || null })),
    health: {
      floors: s.sheets,
      devices: s.devices,
      optional_devices: s.tentative,
      led_runs: s.ledRuns,
      checklists: { lists: s.checklists.lists, items_done: s.checklists.done, items: s.checklists.total, pct: s.checklists.pct, items_missing_photo: s.checklists.missingPhotos },
      tasks: { open: s.tasks.open, overdue: s.tasks.overdue, due_today: s.tasks.dueToday },
      photos: { count: s.photos.count, last_taken: s.photos.lastAt },
      daily_logs: { count: s.logs.count, last_date: s.logs.lastDate },
      ...(office && s.estimate ? { estimate: { total: s.estimate.total, lines_without_price: s.estimate.unpriced } } : {}),
      next_step: { text: s.next.text, link: nextStepLink(ctx.site, project.id, s.next, office) },
    },
  };
}

/** The estimate total and unpriced lines as the Job health card works them out (office). */
async function officeEstimate(ctx: McpContext, base: Project, plan: { sheets: Sheet[]; markers: Marker[]; runs: Run[]; closets: Closet[] }) {
  const owner = await companyOf(ctx);
  const [project, estimateLines, cat, settings] = await Promise.all([ctx.data.withFinance(base), ctx.data.estimateLines(base.id), ctx.data.catalog(owner), ctx.data.settings()]);
  const e = projectEstimate({ project, ...plan, estimateLines }, cat.catalog, cat.products, { ...settings.pricing, ...(project.pricing ?? {}) });
  return { total: e.total, unpriced: e.lines.filter((l) => l.included && l.unitPrice === 0 && l.qty > 0).length };
}

// ---------------------------------------------------------------- search

const SEARCH_TYPES = ["jobs", "tasks", "rfis", "quotes", "invoices", "change_orders"] as const;
type SearchType = (typeof SEARCH_TYPES)[number];
const OFFICE_TYPES: SearchType[] = ["quotes", "invoices", "change_orders"];

interface Hit {
  type: SearchType;
  id: string;
  job_id: string;
  title: string;
  detail?: string | null;
  status?: string | null;
  updated?: string | null;
  link: string;
}

const jobLine = (j: JobRef | undefined) => (j ? [j.client, j.address].filter(Boolean).join(" · ") : null);
/** "RFI-7", "rfi 007", "CO-003", "#12": the number asked for, or null. */
const numberIn = (q: string, prefix: string) => {
  const m = new RegExp(`^${prefix}\\s*-?\\s*0*(\\d{1,6})$`, "i").exec(q.trim());
  return m ? Number(m[1]) : null;
};

async function search(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const raw = String(args.query).trim();
  const term = searchTerm(raw);
  if (!term) return toolError("query needs some letters or numbers to look for.");
  const office = await isOffice(ctx);
  const asked = (Array.isArray(args.types) && args.types.length ? args.types : SEARCH_TYPES) as SearchType[];
  const types = asked.filter((t) => office || !OFFICE_TYPES.includes(t));
  const per = int(args.limit, 10);
  const like = (col: string) => `${col}.ilike.*${term}*`;
  const or = (...cols: string[]) => `&or=${enc(`(${cols.map(like).join(",")})`)}`;
  const jobs = await ctx.data.jobs();
  const live = (rows: Record<string, unknown>[]) => rows.filter((r) => jobs.has(String(r.project_id)));
  const q = `deleted=eq.false&order=updated_at.desc,id.asc&limit=${Math.min(100, per * 4)}`;

  const run: Partial<Record<SearchType, () => Promise<Hit[]>>> = {
    jobs: async () =>
      [...jobs.values()]
        .filter((j) => textMatches([j.client, j.address, j.email, j.phone, ...j.labels], raw) || textMatches([j.client, j.address, j.email, j.phone, ...j.labels], term))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((j) => ({ type: "jobs" as const, id: j.id, job_id: j.id, title: j.client || j.address || "Job", detail: [j.address, j.labels.join(", ")].filter(Boolean).join(" · ") || null, status: j.status, updated: j.updatedAt, link: links.job(ctx.site, j.id) })),
    tasks: async () => {
      const n = numberIn(raw, "#");
      const rows = live(await ctx.data.rows(`/rest/v1/tasks?${q}&select=id,project_id,number,title,status,assignee,due,updated_at${n != null ? `&number=eq.${n}` : or("title", "description", "room")}`, "tasks"));
      return rows.map((r) => ({ type: "tasks" as const, id: String(r.id), job_id: String(r.project_id), title: `#${r.number} ${r.title ?? ""}`.trim(), detail: [r.assignee, r.due ? `due ${r.due}` : null, jobLine(jobs.get(String(r.project_id)))].filter(Boolean).join(" · "), status: String(r.status), updated: String(r.updated_at ?? ""), link: links.task(ctx.site, String(r.project_id), String(r.id)) }));
    },
    rfis: async () => {
      const n = numberIn(raw, "rfi");
      const rows = live(await ctx.data.rows(`/rest/v1/rfis?${q}&select=id,project_id,number,subject,status,due,updated_at${n != null ? `&number=eq.${n}` : or("subject", "question", "answer")}`, "RFIs"));
      return rows.map((r) => ({ type: "rfis" as const, id: String(r.id), job_id: String(r.project_id), title: `RFI-${String(r.number).padStart(3, "0")} ${r.subject ?? ""}`.trim(), detail: jobLine(jobs.get(String(r.project_id))), status: String(r.status), updated: String(r.updated_at ?? ""), link: links.field(ctx.site, String(r.project_id), "rfis") }));
    },
    change_orders: async () => {
      const n = numberIn(raw, "co");
      const rows = live(await ctx.data.rows(`/rest/v1/change_orders?${q}&select=id,project_id,number,title,status,updated_at${n != null ? `&number=eq.${n}` : or("title", "description")}`, "change orders"));
      return rows.map((r) => ({ type: "change_orders" as const, id: String(r.id), job_id: String(r.project_id), title: `CO-${String(r.number).padStart(3, "0")} ${r.title ?? ""}`.trim(), detail: jobLine(jobs.get(String(r.project_id))), status: String(r.status), updated: String(r.updated_at ?? ""), link: links.money(ctx.site, String(r.project_id), "changes") }));
    },
  };
  const docs = async (kinds: string[], type: "quotes" | "invoices"): Promise<Hit[]> => {
    const rows = live(await ctx.data.rows(`/rest/v1/sales_documents?${q}&kind=in.(${kinds.join(",")})&select=id,project_id,kind,number,title,status,client,total,currency,updated_at${or("number", "title", "client->>name", "client->>company", "client->>email")}`, "documents"));
    return rows.map((r) => {
      const c = (r.client ?? {}) as { name?: string };
      const name = r.number ? String(r.number) : r.kind === "quote" ? "Draft quote" : r.kind === "invoice" ? "Draft invoice" : "Draft credit note";
      return { type, id: String(r.id), job_id: String(r.project_id), title: [name, r.title].filter(Boolean).join(" · "), detail: [c.name, `${r.total} ${r.currency}`, jobLine(jobs.get(String(r.project_id)))].filter(Boolean).join(" · "), status: String(r.status), updated: String(r.updated_at ?? ""), link: links.money(ctx.site, String(r.project_id), r.kind === "quote" ? "quote" : "invoices", String(r.id)) };
    });
  };
  run.quotes = () => docs(["quote"], "quotes");
  run.invoices = () => docs(["invoice", "credit_note"], "invoices");

  const results = await Promise.all(types.map(async (t) => [t, await run[t]!()] as const));
  const out: Record<string, unknown> = { query: raw };
  let total = 0;
  for (const [t, hits] of results) {
    total += hits.length;
    out[t] = { total: hits.length, hits: hits.slice(0, per) };
  }
  out.note = total
    ? `${total} match(es). Use the ids with the get_/list_ tools (get_job, get_task, get_rfi, get_quote, get_invoice, get_change_order).${!office && asked.some((t) => OFFICE_TYPES.includes(t)) ? " Quotes, invoices and change orders aren't searched for technicians." : ""}`
    : "Nothing matched. Try fewer or different words (a client's last name, a street, a task word).";
  return toolOk(out);
}

// ---------------------------------------------------------------- list_pins

/** A pin with everything a contractor asks about it (no image, no prices). */
function pinDetail(m: Marker, ctx: { project: Project; typeById: Map<string, DeviceType>; products: Product[]; sheetName: Map<string, string>; closets: Map<string, Closet>; photos: Map<string, number>; site: string; labelOf?: Map<string, string> }) {
  const d = ctx.typeById.get(m.deviceTypeId);
  const pid = productIdFor(m, ctx.project, ctx.products);
  const p = pid ? ctx.products.find((x) => x.id === pid) : undefined;
  const closet = m.closetId ? ctx.closets.get(m.closetId) : undefined;
  const st = m.install?.status;
  const photos = ctx.photos.get(m.id) ?? 0;
  return {
    id: m.id,
    floor: ctx.sheetName.get(m.sheetId) ?? m.sheetId,
    floor_id: m.sheetId,
    label: m.label || null,
    type_id: m.deviceTypeId,
    code: d?.symbol ?? null,
    type: d?.name ?? m.deviceTypeId,
    category: d?.category ?? null,
    room: m.room || null,
    count: markerQty(m),
    tentative: m.tentative || null,
    mount: m.mount,
    product: p ? { id: p.id, name: productTitle(p), chosen_on: m.productId === p.id ? "pin" : "job" } : null,
    cables: markerCables(m),
    closet: closet ? closet.name || closetMeta(closet.kind).name : null,
    loop_from: m.loopFrom ? { id: m.loopFrom, label: ctx.labelOf?.get(m.loopFrom) ?? null } : null,
    circuit: m.circuit || null,
    install: st ? { status: st, by: m.install?.by ?? null, at: m.install?.at ?? null, test: m.install?.test ?? null } : null,
    notes: m.notes || null,
    x: round4(m.x),
    y: round4(m.y),
    photos: photos || null,
    photos_link: photos ? links.devicePhotos(ctx.site, ctx.project.id, m.id) : null,
  };
}

async function listPins(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const [sheets, markers, closets, photos, cat] = await Promise.all([
    ctx.data.liveSheets(project.id),
    ctx.data.liveMarkers(project.id),
    ctx.data.liveClosets(project.id),
    ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT),
    namesCatalog(ctx),
  ]);
  const sheet = str(args.floor) ? resolveFloor(String(args.floor), sheets) : null;
  const type = str(args.type) ? resolveType(String(args.type), cat.catalog, { allowLed: true }) : null;
  const live = new Set(sheets.map((s) => s.id));
  const order = new Map(sheets.map((s, i) => [s.id, i]));
  const room = str(args.room)?.trim();
  const status = str(args.install_status);
  const list = markers
    .filter((m) => live.has(m.sheetId))
    .filter((m) => !sheet || m.sheetId === sheet.id)
    .filter((m) => !type || m.deviceTypeId === type.id)
    .filter((m) => !room || textMatches([m.room], room))
    .filter((m) => args.tentative == null || !!m.tentative === args.tentative)
    .filter((m) => !status || statusOf(m) === status)
    .filter((m) => textMatches([m.label, m.notes, m.room], str(args.text)))
    .sort((a, b) => order.get(a.sheetId)! - order.get(b.sheetId)! || (a.room || "").localeCompare(b.room || "") || a.label.localeCompare(b.label, undefined, { numeric: true }));
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));
  const photoCount = new Map<string, number>();
  for (const p of photos) if (p.markerId) photoCount.set(p.markerId, (photoCount.get(p.markerId) ?? 0) + 1);
  const pctx = { project, typeById, products: cat.products, sheetName: new Map(sheets.map((s) => [s.id, s.name || "Plan"])), closets: new Map(closets.map((c) => [c.id, c])), photos: photoCount, site: ctx.site, labelOf: new Map(markers.map((m) => [m.id, m.label || m.id])) };
  const offset = int(args.offset, 0);
  const { page, total, next_offset } = pageOf(list, offset, int(args.limit, 100));
  // What the filtered set adds up to, by type (count pins count as their count).
  const byType = new Map<string, number>();
  for (const m of list) byType.set(m.deviceTypeId, (byType.get(m.deviceTypeId) ?? 0) + markerQty(m));
  return toolOk({
    job_id: project.id,
    filters: { floor: sheet?.name ?? null, type: type?.name ?? null, room: room || null },
    devices_by_type: [...byType].map(([id, n]) => ({ type_id: id, type: typeById.get(id)?.name ?? id, count: n })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    total,
    next_offset,
    pins: page.map((m) => pinDetail(m, pctx)),
    link: links.plan(ctx.site, project.id),
  });
}

// ---------------------------------------------------------------- get_wiring

async function getWiring(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const [plan, cat] = await Promise.all([ctx.data.plan(project.id), namesCatalog(ctx)]);
  const liveSheets = plan.sheets.filter((s) => !s.deleted);
  const sheet = str(args.floor) ? resolveFloor(String(args.floor), liveSheets.map((s) => ({ ...s, imagePath: null }))) : null;
  const takeoff = computeTakeoff(plan);
  const sheetName = new Map(liveSheets.map((s) => [s.id, s.name || "Plan"]));
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));
  const markerSheet = new Map(plan.markers.map((m) => [m.id, m.sheetId]));
  const ports = portSchedule({ project, ...plan }, cat.catalog, cat.products).filter((r) => !sheet || markerSheet.get(r.markerId) === sheet.id);
  // Home runs per closet: cables by type with their lengths (from the drawn or estimated home-run lines).
  const closets = new Map<string, { id: string | null; name: string; kind: string | null; floor: string | null; cables: Map<string, { runs: number; feet: number; unmeasured: number }>; tentative: number }>();
  for (const r of ports) {
    const key = r.closetId ?? "none";
    let c = closets.get(key);
    if (!c) {
      const cl = plan.closets.find((x) => x.id === r.closetId && !x.deleted);
      c = { id: r.closetId, name: r.closetName, kind: cl ? closetMeta(cl.kind).name : null, floor: cl ? (sheetName.get(cl.sheetId) ?? null) : null, cables: new Map(), tentative: 0 };
      closets.set(key, c);
    }
    const t = c.cables.get(r.cable) ?? { runs: 0, feet: 0, unmeasured: 0 };
    t.runs++;
    if (r.lengthFt != null) t.feet += r.lengthFt;
    else t.unmeasured++;
    c.cables.set(r.cable, t);
    if (r.tentative) c.tentative++;
  }
  const floors = takeoff.floors.filter((f) => !sheet || f.sheetId === sheet.id);
  const led = plan.runs
    .filter((r) => !r.deleted && (r.kind === "led" || r.kind === "stair") && sheetName.has(r.sheetId) && (!sheet || r.sheetId === sheet.id))
    .map((r) => {
      const ft = runLengthFt(r);
      return { id: r.id, floor: sheetName.get(r.sheetId), kind: r.kind, type: r.deviceTypeId ? (typeById.get(r.deviceTypeId)?.name ?? r.deviceTypeId) : "LED strip", feet: ft == null ? null : round1(ft), zone: r.zone || null, switch: r.switchLabel || null, steps: r.steps ?? null, tentative: r.tentative || null, notes: r.notes || null };
    });
  const includePorts = args.include_ports === true;
  const PORT_CAP = 500;
  return toolOk({
    job_id: project.id,
    floor: sheet?.name ?? null,
    note: "Cable feet come from the home-run lines (drawn or estimated from the plan's scale, with the company's slack and drops); runs without a length are counted under unmeasured.",
    cable_totals: floors.length === 1 ? cableTotals(floors[0]) : cableTotals(takeoff.total),
    floors: floors.map((f) => ({ floor: f.name, ...cableTotals(f) })),
    closets: [...closets.values()].map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      floor: c.floor,
      home_runs: [...c.cables.values()].reduce((s, x) => s + x.runs, 0),
      optional_home_runs: c.tentative || null,
      cables: [...c.cables].map(([type, x]) => ({ type, runs: x.runs, feet: round1(x.feet), unmeasured: x.unmeasured || null })),
    })),
    led_runs: led,
    ...(includePorts ? { ports: ports.slice(0, PORT_CAP).map((r) => ({ closet: r.closetName, port: r.port || null, cable: r.cable, label: r.label, device: r.device, room: r.room || null, floor: r.floor, feet: r.lengthFt == null ? null : round1(r.lengthFt), tentative: r.tentative || null })), ports_total: ports.length } : {}),
    link: links.wiring(ctx.site, project.id),
  });
}

function cableTotals(b: { wireFt: Record<string, number>; wireRuns: Record<string, number>; ledTotalFt: number; stairFt: number; unmeasuredRuns: number }) {
  return {
    cables: Object.keys({ ...b.wireFt, ...b.wireRuns }).map((t) => ({ type: t, home_runs: b.wireRuns[t] ?? 0, feet: round1(b.wireFt[t] ?? 0) })),
    led_feet: round1(b.ledTotalFt) || null,
    stair_led_feet: round1(b.stairFt) || null,
    unmeasured_runs: b.unmeasuredRuns || null,
  };
}

// ---------------------------------------------------------------- get_install_progress

async function getInstallProgress(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const [plan, cat, company] = await Promise.all([ctx.data.plan(project.id), namesCatalog(ctx), ctx.data.company().catch(() => null)]);
  // The company's install steps (Settings › Install progress; preferences section installSteps).
  const prefs = (company?.preferences ?? {}) as Record<string, { value?: unknown } | undefined>;
  const mode = installModeOf({ installSteps: typeof prefs.installSteps?.value === "string" ? prefs.installSteps.value : null });
  const sheets = plan.sheets.filter((s) => !s.deleted);
  const live = new Set(sheets.map((s) => s.id));
  const markers = plan.markers.filter((m) => !m.deleted && live.has(m.sheetId));
  const runs = plan.runs.filter((r) => !r.deleted && live.has(r.sheetId));
  const rows = (by: "sheet" | "category" | "closet") =>
    progress(markers, runs, sheets, cat.catalog, { by, closets: plan.closets, mode }).map((r) => ({
      name: r.name,
      devices: r.total,
      done: r.done,
      pct: r.pct,
      by_status: nonZero(r.counts),
      ...(r.runs.total ? { cable_runs: { total: r.runs.total, done: r.runs.done, pct: r.runs.pct, by_status: nonZero(r.runs.counts) } } : {}),
    }));
  const t = progressTotals(markers, cat.catalog, mode);
  const name = new Map(sheets.map((s) => [s.id, s.name || "Plan"]));
  return toolOk({
    job_id: project.id,
    install_steps: mode === "wired" ? "wired only (no testing)" : "pre-wired, installed, tested",
    note: `${mode === "wired" ? "Done = wired (checked off) or verified; the company doesn't test, so its statuses show as wired (roughed)." : "Done = tested or verified."} Optional (tentative) devices and LED strips aren't counted; a count pin counts once per device.`,
    total: { devices: t.total, done: t.done, pct: t.pct, by_status: nonZero(t.counts) },
    by_floor: rows("sheet"),
    by_category: rows("category"),
    by_closet: rows("closet"),
    issues: issues(markers, runs).map((i) => ({ kind: i.table === "markers" ? "device" : "run", id: i.id, label: i.label, floor: name.get(i.sheetId) ?? null, note: i.note, by: i.by, at: i.at })),
    link: links.field(ctx.site, project.id, "progress"),
  });
}

const nonZero = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).filter(([, n]) => n > 0));

// ---------------------------------------------------------------- set_job_status

const JOB_STATUSES: ProjectStatus[] = ["estimate", "approved", "installed"];

async function setJobStatus(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  await requireOffice(ctx, "Changing a job's status is office work in Northpin, and your role on the team is technician. Ask the owner or an admin.");
  const project = await jobOrFail(ctx, String(args.job_id));
  const status = String(args.status) as ProjectStatus;
  const out = (changed: boolean, note: string) => toolOk({ changed, job_id: project.id, status, previous: project.status, note, link: links.job(ctx.site, project.id) });
  if (project.status === status) return out(false, `The job is already ${status}.`);
  const now = ((ctx.now ?? (() => new Date()))()).toISOString();
  const rows = await ctx.data.patch("projects", `id=eq.${enc(project.id)}&deleted=eq.false`, { status, updated_at: editStampAfter(project.updatedAt, now) }, "the status");
  if (!rows[0]) return toolError("You can't change this job's status.");
  if (rows[0].status !== status) return toolError("Someone changed this job in the app at the same moment, so the status wasn't changed. Try again.");
  return out(true, `The job is now ${status}.`);
}

// ---------------------------------------------------------------- tools

const jobId = schemas.jobId;
const floorFilter: JsonSchema = { type: "string", minLength: 1, maxLength: 100, description: 'Only this floor: its id (from list_floors) or name ("2nd floor", "Basement", "Outdoor").' };

export const JOB_TOOLS: Tool<McpContext>[] = [
  {
    name: "search",
    title: "Search Northpin",
    description:
      "One search across the company: jobs (client name, address, email, phone, labels), tasks (title, description, room; \"#12\" for a task number), RFIs (subject, question, answer; \"RFI-7\"), and for the office quotes and invoices (number, title, client name, company or email) and change orders (title, description; \"CO-3\"). Returns typed hits with ids, job ids, status and app links, per type with its total. A good first call when the person names a client, a street or a document number.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 100, description: "What to look for." },
        types: { type: "array", maxItems: 6, items: { type: "string", enum: [...SEARCH_TYPES] }, description: "Only these kinds (default: all the person may see)." },
        limit: schemas.limit(25, 10),
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "Search Northpin", ...ro },
    run: search,
  },
  {
    name: "list_pins",
    title: "List a job's devices",
    description:
      "Every device (pin) on the job's plans with its details, for questions like \"what's in the kitchen?\": floor, label, type and letter code, room, count (a count pin stands for several), optional (tentative), mount, product (brand + model; chosen on the pin or for the job), cables, home-run closet, circuit, install status (with who, when and test result), notes, x/y on the plan, and how many photos are linked. Filter by floor, type (id, code or name), room (words), optional, install status or text in label/notes. Also returns the filtered devices counted by type. No prices, no images (get_floor_plan has the image).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        floor: floorFilter,
        type: { type: "string", minLength: 1, maxLength: 100, description: "Only this device type: id, letter code (C, W…) or name." },
        room: { type: "string", minLength: 1, maxLength: 100, description: "Only rooms containing these words (\"kitchen\", \"master bed\")." },
        tentative: { type: "boolean", description: "true: only optional (?) devices; false: only firm ones." },
        install_status: { type: "string", enum: ["planned", "roughed", "installed", "tested", "verified", "issue"], description: "Only devices at this install status." },
        text: { type: "string", maxLength: 100, description: "Words in the label, notes or room." },
        limit: schemas.limit(300, 100),
        offset: schemas.offset,
      },
      required: ["job_id"],
      additionalProperties: false,
    },
    annotations: { title: "List a job's devices", ...ro },
    run: listPins,
  },
  {
    name: "get_wiring",
    title: "Get a job's wiring",
    description:
      "The job's cabling: cable feet and home runs per cable type (whole job and per floor), home runs per closet / rack with cable types, run counts and feet, and LED runs (type, feet, zone, switch). include_ports adds the closet port schedule (port, cable label, device, room, feet), as the Takeoff › Wiring view shows it. No prices.",
    inputSchema: {
      type: "object",
      properties: { job_id: jobId, floor: floorFilter, include_ports: { type: "boolean", description: "Add the port schedule (up to 500 rows)." } },
      required: ["job_id"],
      additionalProperties: false,
    },
    annotations: { title: "Get a job's wiring", ...ro },
    run: getWiring,
  },
  {
    name: "get_install_progress",
    title: "Get install progress",
    description:
      "How far the install is: devices per status (planned, roughed, installed, tested, verified, issue) and % done (tested or verified) for the whole job, by floor, by category and by closet, cable runs alongside, and the list of devices and runs flagged with an issue (with the note, who and when).",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { title: "Get install progress", ...ro },
    run: getInstallProgress,
  },
  {
    name: "set_job_status",
    title: "Set a job's status",
    description:
      "Move a job to estimate, approved (the client said yes) or installed (the work is done), like the status picker on the job page. Nothing else changes and nothing is sent. Office only.",
    inputSchema: {
      type: "object",
      properties: { job_id: jobId, status: { type: "string", enum: JOB_STATUSES, description: "The new status." } },
      required: ["job_id", "status"],
      additionalProperties: false,
    },
    annotations: { title: "Set a job's status", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: setJobStatus,
  },
];

