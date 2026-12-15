// The connector's field tools (server-only): tasks (read, and add one), photos (metadata, and one photo as an image),
// checklists, daily logs (read, and add a note as a new log entry), forms, RFIs, the schedule look-ahead and job files.
// No prices here, so technicians use all of it, as in the app. Read as the person (RLS), worked out with the app's own
// code (src/lib/tasks.ts, fieldDocs.ts, dailyReport.ts, forms/forms.ts, rfis.ts, schedule.ts).
import { checklistProgress, itemComplete, itemPhotos } from "@/lib/fieldDocs";
import { computeCalcs, formProgress, isInput, tableRows } from "@/lib/forms/forms";
import { totals as reportTotals, weatherLine } from "@/lib/dailyReport";
import { isOverdue as rfiOverdue, rfiCode } from "@/lib/rfis";
import { itemStatus, lookahead, lookaheadWindow, schedulePercent } from "@/lib/schedule";
import { toRemote } from "@/lib/syncMap";
import { filterTasks, isClosed, isOverdue as taskOverdue, newTask, nextTaskNumber, priorityInfo, sortTasks, statusInfo, taskPlacement, type TaskFilter } from "@/lib/tasks";
import { isDay } from "@/lib/documents";
import type { Checklist, JobDocument, JobForm, JobLog, Marker, Photo, PhotoComment, PlanTask, Rfi, ScheduleItem, TaskPriority, TaskStatus } from "@/lib/types";
import { jobOrFail, stableId, toBase64, type McpContext } from "./context";
import { sniffImage, ToolError, type JobRef } from "./data";
import { clip, int, links, pageOf, ro, schemas, str, textMatches, utcDay } from "./format";
import { PHOTO_OMIT } from "./jobTools";
import { resolveFloor } from "./pins";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

/** Photos larger than this aren't sent to Claude as an image. */
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const RFI_OMIT = ["share_token", "sender"];
const SHOWABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const nowOf = (ctx: McpContext) => (ctx.now ?? (() => new Date()))();
const dayOf = (ctx: McpContext) => utcDay(nowOf(ctx));

/** A job's live floors by id → name. */
async function floorNames(ctx: McpContext, jobId: string) {
  const sheets = await ctx.data.liveSheets(jobId);
  return { sheets, name: new Map(sheets.map((s) => [s.id, s.name || "Plan"])) };
}

/** Who is calling, as the app writes a name ("created by", "author"): their name on the team, else their email. */
async function myName(ctx: McpContext): Promise<string> {
  const team = await ctx.data.team().catch(() => null);
  const me = team?.members.find((m) => m.userId === ctx.user.id);
  return me?.name?.trim() || me?.email || ctx.user.email || "Claude";
}

const jobRefOut = (j: JobRef | undefined) => (j ? { client: j.client || null, address: j.address || null } : null);
const checkDay = (v: unknown, field: string) => {
  if (v == null) return;
  if (typeof v !== "string" || !isDay(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ToolError(`${field} must be a date like 2026-12-31.`, "invalid");
};

// ---------------------------------------------------------------- tasks

const TASK_STATUSES: TaskStatus[] = ["open", "in_progress", "ready", "done", "verified"];
const PRIORITY_IDS: Record<string, TaskPriority> = { high: 1, medium: 2, low: 3 };
const priorityName = (p: number | null | undefined) => (p === 1 ? "high" : p === 2 ? "medium" : p === 3 ? "low" : null);

function taskSummary(t: PlanTask, site: string, day: string, extra: { floor?: string | null; job?: JobRef } = {}) {
  const open = (t.checklist ?? []).filter((i) => !i.done).length;
  return {
    id: t.id,
    job_id: t.projectId,
    ...(extra.job ? { job: jobRefOut(extra.job) } : {}),
    number: t.number,
    title: t.title,
    status: t.status,
    status_label: statusInfo(t.status).label,
    priority: priorityName(t.priority),
    assignee: t.assignee || null,
    due: t.due || null,
    overdue: taskOverdue(t, day) || null,
    category: t.category || null,
    floor: extra.floor ?? null,
    room: t.room || null,
    pin_id: t.markerId || null,
    placed: taskPlacement(t),
    tags: t.tags?.length ? t.tags : null,
    checklist_open: (t.checklist ?? []).length ? open : null,
    photos: t.photoIds?.length || null,
    updated: t.updatedAt,
    link: links.task(site, t.projectId, t.id),
  };
}

async function listTasks(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const day = dayOf(ctx);
  const f: TaskFilter = {
    status: Array.isArray(args.status) && args.status.length ? (args.status as TaskStatus[]) : args.include_closed ? undefined : TASK_STATUSES.filter((s) => !isClosed(s)),
    assignee: str(args.assignee) ? [String(args.assignee)] : undefined,
    due: (str(args.due) as TaskFilter["due"]) ?? null,
    text: str(args.text),
    markerId: str(args.pin_id) ?? null,
  };
  let tasks: PlanTask[];
  let names = new Map<string, string>();
  let jobs: Map<string, JobRef> | null = null;
  if (str(args.job_id)) {
    const project = await jobOrFail(ctx, String(args.job_id));
    const fl = await floorNames(ctx, project.id);
    names = fl.name;
    if (str(args.floor)) f.sheetId = resolveFloor(String(args.floor), fl.sheets).id;
    tasks = await ctx.data.jobRows<PlanTask>("tasks", project.id, "tasks");
  } else {
    if (str(args.floor) || str(args.pin_id)) return toolError("floor and pin_id need a job_id.");
    jobs = await ctx.data.jobs();
    const statusFilter = f.status?.length ? `&status=in.(${f.status.join(",")})` : "";
    tasks = (await ctx.data.companyRows<PlanTask>("tasks", statusFilter, "tasks")).filter((t) => jobs!.has(t.projectId));
  }
  const list = sortTasks(filterTasks(tasks, f, day), "due");
  const { page, total, next_offset } = pageOf(list, int(args.offset, 0), int(args.limit, 50));
  return toolOk({
    today: day,
    total,
    next_offset,
    tasks: page.map((t) => taskSummary(t, ctx.site, day, { floor: t.sheetId ? (names.get(t.sheetId) ?? null) : null, job: jobs?.get(t.projectId) })),
    ...(str(args.job_id) ? { link: links.tasks(ctx.site, String(args.job_id)) } : {}),
  });
}

async function getTask(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const t = await ctx.data.rowById<PlanTask>("tasks", String(args.task_id), "task");
  if (!t || t.deleted) return toolError(`No task with id "${String(args.task_id)}" that you can see. Use list_tasks or search to find it.`);
  const project = await jobOrFail(ctx, t.projectId);
  const [fl, photos, pin] = await Promise.all([
    floorNames(ctx, project.id),
    t.photoIds?.length ? ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT) : Promise.resolve([] as Photo[]),
    t.markerId ? ctx.data.markersByIds([t.markerId]) : Promise.resolve([] as Marker[]),
  ]);
  const day = dayOf(ctx);
  const activity = t.activity ?? [];
  const m = pin[0] && !pin[0].deleted ? pin[0] : null;
  return toolOk({
    task: {
      ...taskSummary(t, ctx.site, day, { floor: t.sheetId ? (fl.name.get(t.sheetId) ?? null) : null }),
      description: t.description || null,
      priority_label: priorityInfo(t.priority)?.label ?? null,
      start_date: t.startDate || null,
      watchers: t.watchers?.length ? t.watchers : null,
      pin: m ? { id: m.id, label: m.label || null, room: m.room || null } : null,
      position: taskPlacement(t) === "pin" ? { x: t.x, y: t.y } : null,
      checklist: (t.checklist ?? []).map((i) => ({ text: i.text, done: !!i.done, done_by: i.doneBy || null, done_at: i.doneAt || null, note: i.note || null })),
      photos: (t.photoIds ?? []).map((id) => {
        const p = photos.find((x) => x.id === id && !x.deleted);
        return p ? { id: p.id, caption: p.caption || null, taken_at: p.takenAt, link: links.photo(ctx.site, project.id, p.id) } : null;
      }).filter(Boolean),
      comments: activity.filter((e) => e.kind === "comment").map((e) => ({ by: e.by, at: e.at, text: e.text ?? "" })),
      history: activity.filter((e) => e.kind !== "comment").slice(-30).map((e) => ({ kind: e.kind, by: e.by, at: e.at, from: e.from ?? null, to: e.to ?? null, text: e.text ?? null })),
      created_by: t.createdBy || null,
      created: t.createdAt,
      closed_at: t.closedAt || null,
      verified_by: t.verifiedBy || null,
      verified_at: t.verifiedAt || null,
    },
  });
}

/** Team names a task can be assigned to; null when the person works alone (any name goes). */
async function teamNames(ctx: McpContext): Promise<string[] | null> {
  const team = await ctx.data.team().catch(() => null);
  if (!team) return null;
  return team.members.map((m) => m.name.trim() || m.email || "").filter(Boolean);
}

/** The team member a name means: the whole name (any case), or a first name only one person has. */
export function resolveAssignee(text: string, names: string[] | null): string {
  const q = text.trim();
  if (!names) return q;
  const lc = q.toLowerCase();
  const exact = names.filter((n) => n.toLowerCase() === lc);
  if (exact.length === 1) return exact[0];
  const first = names.filter((n) => n.toLowerCase().split(/\s+/)[0] === lc || n.toLowerCase().startsWith(`${lc} `));
  if (first.length === 1) return first[0];
  const list = names.length ? names.join(", ") : "(nobody yet)";
  if (first.length > 1) throw new ToolError(`"${q}" could be ${first.join(" or ")}. Use the full name.`, "invalid");
  throw new ToolError(`Nobody on the team is called "${q}". The team: ${list}.`, "invalid");
}

async function addTask(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const requestId = String(args.request_id).trim();
  if (!requestId) return toolError("request_id can't be blank.");
  const title = String(args.title).trim();
  if (!title) return toolError("title can't be blank.");
  if ((args.x == null) !== (args.y == null)) return toolError("Give both x and y, or neither.");
  if (args.x != null && !str(args.floor) && !str(args.pin_id)) return toolError("x/y need a floor (or a pin_id).");
  checkDay(args.due, "due");
  const project = await jobOrFail(ctx, String(args.job_id));
  const id = await stableId("northpin-mcp-task", ctx.user.id, project.id, requestId);

  const already = async (): Promise<ToolResult | null> => {
    const t = await ctx.data.rowById<PlanTask>("tasks", id, "task");
    if (!t) return null;
    if (t.projectId !== project.id) return toolError("This request_id was already used for something else. Use a new request_id.");
    if (t.deleted) return toolError("The task made for this request_id was deleted in Northpin. Use a new request_id to add another one.");
    const floor = t.sheetId ? ((await floorNames(ctx, project.id)).name.get(t.sheetId) ?? null) : null;
    return toolOk({ created: false, note: "This task was already added for this request_id; nothing new was added.", task: taskSummary(t, ctx.site, dayOf(ctx), { floor }) });
  };
  const existing = await already();
  if (existing) return existing;

  const [fl, all, names, by] = await Promise.all([floorNames(ctx, project.id), ctx.data.jobRows<PlanTask>("tasks", project.id, "tasks"), teamNames(ctx), myName(ctx)]);
  // Numbers count deleted tasks too (never reused): read them as well.
  const deletedNumbers = await ctx.data.rows(`/rest/v1/tasks?project_id=eq.${encodeURIComponent(project.id)}&deleted=eq.true&select=number&order=number.desc&limit=1`, "tasks");
  let sheetId: string | null = str(args.floor) ? resolveFloor(String(args.floor), fl.sheets).id : null;
  let x = typeof args.x === "number" ? args.x : null;
  let y = typeof args.y === "number" ? args.y : null;
  let room = str(args.room)?.trim() || null;
  let markerId: string | null = null;
  if (str(args.pin_id)) {
    const m = (await ctx.data.markersByIds([String(args.pin_id)]))[0];
    if (!m || m.deleted || m.projectId !== project.id || !fl.name.has(m.sheetId)) return toolError(`No pin "${String(args.pin_id)}" on this job. Use list_pins to find it.`);
    if (sheetId && sheetId !== m.sheetId) return toolError("That pin is on another floor than the one given.");
    markerId = m.id;
    sheetId = m.sheetId;
    if (x == null) ({ x, y } = { x: m.x, y: m.y });
    room ??= m.room?.trim() || null;
  }
  const assignee = str(args.assignee)?.trim() ? resolveAssignee(String(args.assignee), names) : null;
  const priority = str(args.priority) ? PRIORITY_IDS[String(args.priority)] : null;
  const now = nowOf(ctx).toISOString();
  const number = nextTaskNumber([...all, ...deletedNumbers.map((r) => ({ number: Number(r.number) || 0 }))]);
  const task = newTask(
    {
      id,
      projectId: project.id,
      number,
      title,
      description: str(args.description)?.trim() || null,
      priority,
      category: str(args.category)?.trim() || null,
      assignee,
      due: str(args.due) ?? null,
      sheetId,
      x: x == null ? null : Math.round(x * 10_000) / 10_000,
      y: y == null ? null : Math.round(y! * 10_000) / 10_000,
      markerId,
      room,
      createdBy: by,
    },
    by,
    now,
  );
  await ctx.data.insertIfAbsent("tasks", [toRemote("tasks", task as unknown as Record<string, unknown>)], "tasks");
  const saved = await ctx.data.rowById<PlanTask>("tasks", id, "task");
  if (!saved) return toolError("Couldn't save the task. Try again with the same request_id.");
  if (saved.number !== number || saved.title !== title) return (await already()) ?? toolError("Couldn't save the task. Try again.");
  return toolOk({
    created: true,
    note: `Added task #${number}${assignee ? ` for ${assignee}` : ""}${sheetId ? ` on ${fl.name.get(sheetId)}` : ""}.`,
    task: taskSummary(saved, ctx.site, dayOf(ctx), { floor: sheetId ? fl.name.get(sheetId) : null }),
  });
}

// ---------------------------------------------------------------- photos

function photoOut(p: Photo, site: string, extra: { floor?: string | null; pin?: Marker; comments?: number }) {
  return {
    id: p.id,
    kind: p.kind === "video" ? "video" : "photo",
    taken_at: p.takenAt,
    taken_by: p.takenBy || null,
    caption: p.caption || null,
    tags: p.tags?.length ? p.tags : null,
    room: p.room || null,
    floor: extra.floor ?? null,
    pin: extra.pin ? { id: extra.pin.id, label: extra.pin.label || null } : p.markerId ? { id: p.markerId } : null,
    gps: p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null,
    duration_sec: p.kind === "video" ? (p.durationSec ?? null) : null,
    size_px: p.width && p.height ? `${p.width}×${p.height}` : null,
    before_photo_id: p.beforeId || null,
    checklist_id: p.checklistId || null,
    comments: extra.comments || null,
    link: links.photo(site, p.projectId, p.id),
  };
}

async function listPhotos(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  checkDay(args.since, "since");
  checkDay(args.until, "until");
  const project = await jobOrFail(ctx, String(args.job_id));
  const [photos, comments, markers, fl] = await Promise.all([
    ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT),
    ctx.data.jobRows<PhotoComment>("photoComments", project.id, "photo comments"),
    ctx.data.liveMarkers(project.id),
    floorNames(ctx, project.id),
  ]);
  const tags = (Array.isArray(args.tags) ? args.tags : str(args.tag) ? [args.tag] : []).map((x) => String(x).toLowerCase());
  const since = str(args.since);
  const until = str(args.until);
  const room = str(args.room);
  const kind = str(args.kind);
  const list = photos
    .filter((p) => !p.deleted)
    .filter((p) => !tags.length || tags.every((t) => (p.tags ?? []).some((x) => x.toLowerCase() === t)))
    .filter((p) => !str(args.pin_id) || p.markerId === args.pin_id)
    .filter((p) => !room || textMatches([p.room], room))
    .filter((p) => !kind || (kind === "video" ? p.kind === "video" : p.kind !== "video"))
    .filter((p) => !since || p.takenAt.slice(0, 10) >= since)
    .filter((p) => !until || p.takenAt.slice(0, 10) <= until)
    .filter((p) => textMatches([p.caption, p.room, ...(p.tags ?? []), p.takenBy], str(args.text)))
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt) || a.id.localeCompare(b.id));
  const nComments = new Map<string, number>();
  for (const c of comments) nComments.set(c.photoId, (nComments.get(c.photoId) ?? 0) + 1);
  const pins = new Map(markers.map((m) => [m.id, m]));
  const { page, total, next_offset } = pageOf(list, int(args.offset, 0), int(args.limit, 50));
  const used = new Map<string, number>();
  for (const p of photos) for (const t of p.tags ?? []) used.set(t, (used.get(t) ?? 0) + 1);
  return toolOk({
    job_id: project.id,
    total,
    next_offset,
    photos: page.map((p) => photoOut(p, ctx.site, { floor: p.sheetId ? (fl.name.get(p.sheetId) ?? null) : null, pin: p.markerId ? pins.get(p.markerId) : undefined, comments: nComments.get(p.id) })),
    tags_in_use: [...used].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([t]) => t),
    note: "Use get_photo with an id to look at one (the picture itself, or a video's poster frame).",
    link: links.photos(ctx.site, project.id),
  });
}

async function getPhoto(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const p = await ctx.data.rowById<Photo>("photos", String(args.photo_id), "photo", PHOTO_OMIT);
  if (!p || p.deleted) return toolError(`No photo with id "${String(args.photo_id)}" that you can see. Use list_photos to find it.`);
  const project = await jobOrFail(ctx, p.projectId);
  const [comments, fl, pin] = await Promise.all([
    ctx.data.rows(`/rest/v1/photo_comments?photo_id=eq.${encodeURIComponent(p.id)}&deleted=eq.false&select=author,text,created_at&order=created_at.asc&limit=200`, "photo comments"),
    floorNames(ctx, project.id),
    p.markerId ? ctx.data.markersByIds([p.markerId]) : Promise.resolve([] as Marker[]),
  ]);
  const image = p.imageId ? await ctx.data.storedImage(`${project.id}/${p.imageId}`, MAX_PHOTO_BYTES) : ({ kind: "missing" } as const);
  const mime = image.kind === "ok" ? (sniffImage(image.bytes) ?? image.mime) : null;
  const showable = image.kind === "ok" && !!mime && SHOWABLE.has(mime);
  const what = p.kind === "video" ? "The video's poster frame" : "The photo";
  const note = showable
    ? `${what} follows.${p.kind === "video" ? " The clip itself isn't sent; open the link to play it." : ""}`
    : image.kind === "too_big"
      ? `${what} is too large to send (${(image.size / 1024 / 1024).toFixed(1)} MB); open the link to see it.`
      : image.kind === "ok"
        ? `${what} is in a format Claude can't view (${mime || "unknown"}); open the link to see it.`
        : `${what} isn't uploaded yet (the device that took it hasn't synced it).`;
  const result = toolOk({
    photo: {
      ...photoOut(p, ctx.site, { floor: p.sheetId ? (fl.name.get(p.sheetId) ?? null) : null, pin: pin[0] && !pin[0].deleted ? pin[0] : undefined }),
      comments: comments.map((c) => ({ by: c.author ?? null, at: c.created_at, text: c.text })),
    },
    image: showable ? "included" : image.kind === "ok" ? "unsupported" : image.kind,
    note,
  });
  if (showable && image.kind === "ok") result.content.push({ type: "image", data: toBase64(image.bytes), mimeType: mime! });
  return result;
}

// ---------------------------------------------------------------- checklists

async function listChecklists(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const [lists, photos] = await Promise.all([ctx.data.jobRows<Checklist>("checklists", project.id, "checklists"), ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT)]);
  return toolOk({
    job_id: project.id,
    checklists: lists
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => {
        const p = checklistProgress(c, photos);
        return { id: c.id, name: c.name, items: p.total, done: p.done, pct: p.pct, items_missing_photo: p.missingPhotos || null, updated: c.updatedAt };
      }),
    link: links.field(ctx.site, project.id, "checklists"),
  });
}

async function getChecklist(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const c = await ctx.data.rowById<Checklist>("checklists", String(args.checklist_id), "checklist");
  if (!c || c.deleted) return toolError(`No checklist with id "${String(args.checklist_id)}" that you can see. Use list_checklists to find it.`);
  const project = await jobOrFail(ctx, c.projectId);
  const photos = await ctx.data.jobRows<Photo>("photos", project.id, "photos", PHOTO_OMIT);
  const p = checklistProgress(c, photos);
  return toolOk({
    checklist: {
      id: c.id,
      job_id: c.projectId,
      name: c.name,
      done: p.done,
      items_total: p.total,
      pct: p.pct,
      items: (c.items ?? []).map((i) => {
        const n = itemPhotos(photos, c.id, i.id).length;
        return { text: i.text, done: !!i.done, complete: itemComplete(i, n), needs_photo: i.requiresPhoto || null, photos: n || null, done_by: i.doneBy || null, done_at: i.doneAt || null, note: i.note || null, assignee: i.assignee || null, due: i.due || null };
      }),
      link: links.field(ctx.site, c.projectId, "checklists"),
    },
  });
}

// ---------------------------------------------------------------- daily logs

function logSummary(l: JobLog, site: string) {
  const t = reportTotals(l.report);
  return {
    id: l.id,
    date: l.date,
    title: l.title || null,
    author: l.author || null,
    signed: l.report?.signature ? { by: l.report.signature.name, at: l.report.signature.signedAt } : null,
    weather: weatherLine(l.report?.weather) || null,
    crew: t.crew || null,
    man_hours: t.manHours || null,
    delay_hours: t.delayHours || null,
    safety_incident: l.report?.safety?.incident || null,
    text: clip(l.body, 300) || null,
    photos: l.photoIds?.length || null,
    updated: l.updatedAt,
    link: links.field(site, l.projectId, "logs"),
  };
}

async function listDailyLogs(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  checkDay(args.since, "since");
  checkDay(args.until, "until");
  const project = await jobOrFail(ctx, String(args.job_id));
  const since = str(args.since);
  const until = str(args.until);
  const logs = (await ctx.data.jobRows<JobLog>("jobLogs", project.id, "daily logs"))
    .filter((l) => (!since || l.date >= since) && (!until || l.date <= until))
    .filter((l) => textMatches([l.title, l.body, l.author, ...(l.report?.work ?? []).map((w) => w.text)], str(args.text)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
  const { page, total, next_offset } = pageOf(logs, int(args.offset, 0), int(args.limit, 30));
  return toolOk({ job_id: project.id, total, next_offset, logs: page.map((l) => logSummary(l, ctx.site)), link: links.field(ctx.site, project.id, "logs") });
}

async function getDailyLog(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const l = await ctx.data.rowById<JobLog>("jobLogs", String(args.log_id), "daily log");
  if (!l || l.deleted) return toolError(`No daily log with id "${String(args.log_id)}" that you can see. Use list_daily_logs to find it.`);
  const project = await jobOrFail(ctx, l.projectId);
  const fl = await floorNames(ctx, project.id);
  const r = l.report ?? null;
  return toolOk({
    log: {
      ...logSummary(l, ctx.site),
      text: l.body || null,
      report: r
        ? {
            weather: r.weather ? { summary: r.weather.summary || null, high_f: r.weather.tempHighF ?? null, low_f: r.weather.tempLowF ?? null, precip_in: r.weather.precipIn ?? null, wind_mph: r.weather.windMph ?? null } : null,
            crew: (r.crew ?? []).filter((c) => c.name?.trim()).map((c) => ({ name: c.name, hours: c.hours, role: c.role || null })),
            work: (r.work ?? []).filter((w) => w.text?.trim()).map((w) => ({ text: w.text, floor: w.sheetId ? (fl.name.get(w.sheetId) ?? null) : null, area: w.area || null })),
            deliveries: r.deliveries?.length ? r.deliveries : null,
            equipment: r.equipment?.length ? r.equipment : null,
            delays: (r.delays ?? []).filter((d) => d.reason?.trim()).map((d) => ({ reason: d.reason, hours: d.hours ?? null, ongoing: d.ongoing || null })),
            safety: r.safety ? { incident: !!r.safety.incident, notes: r.safety.notes || null } : null,
            visitors: r.visitors?.length ? r.visitors : null,
          }
        : null,
      photo_ids: l.photoIds?.length ? l.photoIds : null,
    },
  });
}

async function addJobNote(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const requestId = String(args.request_id).trim();
  if (!requestId) return toolError("request_id can't be blank.");
  const text = String(args.text).trim();
  if (!text) return toolError("text can't be blank.");
  checkDay(args.date, "date");
  const project = await jobOrFail(ctx, String(args.job_id));
  const id = await stableId("northpin-mcp-log", ctx.user.id, project.id, requestId);
  const already = async (): Promise<ToolResult | null> => {
    const l = await ctx.data.rowById<JobLog>("jobLogs", id, "daily log");
    if (!l) return null;
    if (l.projectId !== project.id) return toolError("This request_id was already used for something else. Use a new request_id.");
    if (l.deleted) return toolError("The note made for this request_id was deleted in Northpin. Use a new request_id to add another one.");
    return toolOk({ created: false, note: "This note was already added for this request_id; nothing new was added.", log: logSummary(l, ctx.site) });
  };
  const existing = await already();
  if (existing) return existing;
  const now = nowOf(ctx).toISOString();
  const date = str(args.date) ?? utcDay(nowOf(ctx));
  const log: JobLog = { id, projectId: project.id, date, title: str(args.title)?.trim() || null, body: text, author: await myName(ctx), photoIds: [], report: null, createdAt: now, updatedAt: now };
  await ctx.data.insertIfAbsent("job_logs", [toRemote("jobLogs", log as unknown as Record<string, unknown>)], "daily logs");
  const saved = await ctx.data.rowById<JobLog>("jobLogs", id, "daily log");
  if (!saved) return toolError("Couldn't save the note. Try again with the same request_id.");
  return toolOk({ created: true, note: `Added a daily log entry for ${date}. Existing logs weren't changed.`, log: logSummary(saved, ctx.site) });
}

// ---------------------------------------------------------------- forms

async function listForms(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const forms = (await ctx.data.jobRows<JobForm>("forms", project.id, "forms"))
    .filter((f) => !str(args.status) || f.status === args.status)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return toolOk({
    job_id: project.id,
    forms: forms.map((f) => {
      const p = formProgress(f);
      return {
        id: f.id,
        name: f.name,
        category: f.template?.category ?? null,
        status: f.status,
        answered: p.answered,
        fields: p.total,
        required_missing: p.required - p.requiredDone || null,
        submitted_by: f.submittedBy || null,
        submitted_at: f.submittedAt || null,
        created_by: f.createdBy || null,
        updated: f.updatedAt,
        link: links.field(ctx.site, project.id, "forms", { form: f.id }),
      };
    }),
  });
}

/** A form's answer as text a model reads: numbers and choices as typed, tables as rows, photos and signatures counted. */
function answerOf(field: JobForm["template"]["fields"][number], v: unknown, form: JobForm, calcs: Record<string, number | null>): unknown {
  switch (field.type) {
    case "calc":
      return calcs[field.id] ?? null;
    case "photo":
      return Array.isArray(v) && v.length ? `${v.length} photo(s)` : null;
    case "signature": {
      const s = (form.signatures ?? []).find((x) => x.fieldId === field.id);
      return s ? `Signed by ${s.name}${s.role ? ` (${s.role})` : ""} on ${s.signedAt.slice(0, 10)}` : null;
    }
    case "table":
      return tableRows(v).map((row) => Object.fromEntries((field.columns ?? []).map((c) => [c.label, row[c.id] ?? null])));
    case "yesno":
      return v === true || v === "yes" ? "yes" : v === false || v === "no" ? "no" : v === "na" ? "n/a" : (v ?? null);
    default:
      return v === "" || v === undefined ? null : v;
  }
}

async function getForm(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const f = await ctx.data.rowById<JobForm>("forms", String(args.form_id), "form");
  if (!f || f.deleted) return toolError(`No form with id "${String(args.form_id)}" that you can see. Use list_forms to find it.`);
  await jobOrFail(ctx, f.projectId);
  const calcs = computeCalcs(f.template, f.values ?? {});
  const p = formProgress(f);
  return toolOk({
    form: {
      id: f.id,
      job_id: f.projectId,
      name: f.name,
      category: f.template?.category ?? null,
      status: f.status,
      answered: p.answered,
      fields_total: p.total,
      submitted_by: f.submittedBy || null,
      submitted_at: f.submittedAt || null,
      fields: (f.template?.fields ?? []).map((fd) =>
        fd.type === "heading" ? { heading: fd.label } : { label: fd.label, type: fd.type, ...(fd.unit ? { unit: fd.unit } : {}), required: (isInput(fd) && fd.required) || null, answer: answerOf(fd, f.values?.[fd.id], f, calcs) },
      ),
      link: links.field(ctx.site, f.projectId, "forms", { form: f.id }),
    },
  });
}

// ---------------------------------------------------------------- RFIs

function rfiSummaryOut(r: Rfi, site: string, day: string, job?: JobRef) {
  return {
    id: r.id,
    job_id: r.projectId,
    ...(job ? { job: jobRefOut(job) } : {}),
    number: rfiCode(r.number),
    subject: r.subject,
    status: r.status,
    waiting_on: r.status === "open" ? (r.ballInCourt === "them" ? "them" : "us") : null,
    priority: r.priority || null,
    due: r.due || null,
    overdue: rfiOverdue(r, day) || null,
    to: [r.toName, r.toCompany].filter(Boolean).join(", ") || null,
    cost_impact: r.costImpact || null,
    schedule_impact: r.scheduleImpact || null,
    sent_at: r.sentAt || null,
    answered_at: r.answeredAt || null,
    updated: r.updatedAt,
    link: links.field(site, r.projectId, "rfis"),
  };
}

async function listRfis(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const day = dayOf(ctx);
  let rfis: Rfi[];
  let jobs: Map<string, JobRef> | null = null;
  if (str(args.job_id)) {
    const project = await jobOrFail(ctx, String(args.job_id));
    rfis = await ctx.data.jobRows<Rfi>("rfis", project.id, "RFIs", RFI_OMIT);
  } else {
    jobs = await ctx.data.jobs();
    rfis = (await ctx.data.companyRows<Rfi>("rfis", str(args.status) ? `&status=eq.${encodeURIComponent(String(args.status))}` : "", "RFIs", RFI_OMIT)).filter((r) => jobs!.has(r.projectId));
  }
  const list = rfis
    .filter((r) => (str(args.status) ? r.status === args.status : r.status !== "void"))
    .filter((r) => !args.overdue || rfiOverdue(r, day))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const { page, total, next_offset } = pageOf(list, int(args.offset, 0), int(args.limit, 50));
  return toolOk({ today: day, total, next_offset, rfis: page.map((r) => rfiSummaryOut(r, ctx.site, day, jobs?.get(r.projectId))) });
}

async function getRfi(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const r = await ctx.data.rowById<Rfi>("rfis", String(args.rfi_id), "RFI", RFI_OMIT);
  if (!r || r.deleted) return toolError(`No RFI with id "${String(args.rfi_id)}" that you can see. Use list_rfis or search to find it.`);
  await jobOrFail(ctx, r.projectId);
  return toolOk({
    rfi: {
      ...rfiSummaryOut(r, ctx.site, dayOf(ctx)),
      question: r.question,
      suggestion: r.suggestion || null,
      answer: r.answer || null,
      answered_by: r.answeredBy || null,
      to_name: r.toName || null,
      to_company: r.toCompany || null,
      to_email: r.toEmail || null,
      cc: r.cc?.length ? r.cc : null,
      pin_id: r.markerId || null,
      task_id: r.taskId || null,
      photo_ids: r.photoIds?.length ? r.photoIds : null,
      closed_at: r.closedAt || null,
      created_by: r.createdBy || null,
      created: r.createdAt,
    },
  });
}

// ---------------------------------------------------------------- schedule

async function getSchedule(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const day = str(args.today) ?? dayOf(ctx);
  checkDay(day, "today");
  const weeks = int(args.weeks, 3);
  const win = lookaheadWindow(day, weeks);
  let items: ScheduleItem[];
  let jobs: Map<string, JobRef> | null = null;
  let percent: number | null = null;
  if (str(args.job_id)) {
    const project = await jobOrFail(ctx, String(args.job_id));
    const all = await ctx.data.jobRows<ScheduleItem>("scheduleItems", project.id, "schedule");
    percent = all.length ? schedulePercent(all) : null;
    items = args.all ? [...all].sort((a, b) => a.start.localeCompare(b.start)) : lookahead(all, day, weeks);
  } else {
    jobs = await ctx.data.jobs();
    const rows = await ctx.data.companyRows<ScheduleItem>("scheduleItems", `&start_date=lte.${win.to}&end_date=gte.${win.from}`, "schedule");
    items = lookahead(rows.filter((i) => jobs!.has(i.projectId)), day, weeks);
  }
  const names = new Map(items.map((i) => [i.id, i.name]));
  return toolOk({
    today: day,
    window: args.all ? null : win,
    ...(percent != null ? { job_progress_pct: percent } : {}),
    items: items.map((i) => ({
      id: i.id,
      job_id: i.projectId,
      ...(jobs ? { job: jobRefOut(jobs.get(i.projectId)) } : {}),
      name: i.name,
      phase: i.phase || null,
      start: i.start,
      end: i.end,
      status: itemStatus(i, day),
      progress_pct: i.progress ?? 0,
      crew: i.crew?.length ? i.crew : null,
      hours_planned: i.hoursPlanned ?? null,
      after: i.dependsOn?.length ? i.dependsOn.map((d) => names.get(d.id) ?? d.id) : null,
      notes: i.notes || null,
      link: links.field(ctx.site, i.projectId, "schedule"),
    })),
    note: "status: done, late (past its end, not finished), behind (progress trails the days gone by), active or upcoming.",
  });
}

// ---------------------------------------------------------------- files

async function listFiles(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const project = await jobOrFail(ctx, String(args.job_id));
  const files = (await ctx.data.jobRows<JobDocument>("documents", project.id, "files"))
    .filter((f) => textMatches([f.name], str(args.text)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return toolOk({
    job_id: project.id,
    files: files.map((f) => ({ id: f.id, name: f.name, type: f.mime || null, size_kb: f.size ? Math.round(f.size / 1024) : null, added: f.createdAt })),
    note: "File contents aren't read by the connector; open them in the app.",
    link: links.field(ctx.site, project.id, "files"),
  });
}

// ---------------------------------------------------------------- tools

const jobId = schemas.jobId;
const optionalJob: JsonSchema = { ...schemas.jobId, description: "Only this job (default: every job you can see)." };
const requestId: JsonSchema = { type: "string", minLength: 1, maxLength: 100, description: "Any text you choose for this request (e.g. a UUID). Retrying with the same request_id returns what was already added." };
const job = (extra: Record<string, JsonSchema> = {}, required: string[] = ["job_id"]) => ({ type: "object" as const, properties: { job_id: jobId, ...extra }, required, additionalProperties: false });
const byId = (field: string, what: string) => ({ type: "object" as const, properties: { [field]: schemas.id(what) }, required: [field], additionalProperties: false });

export const FIELD_TOOLS: Tool<McpContext>[] = [
  {
    name: "list_tasks",
    title: "List tasks",
    description:
      "Tasks (punch list and issues) on one job or across every job: number, title, status (open, in_progress, ready = ready for review, done = completed, verified), priority, assignee, due date and whether it's overdue, floor, room, linked pin, open checklist items, photo count and a link. Open ones only unless status or include_closed is given. Sorted by due date. Overdue and due use today's date in UTC.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: optionalJob,
        status: { type: "array", maxItems: 5, items: { type: "string", enum: TASK_STATUSES }, description: "Only these statuses." },
        include_closed: { type: "boolean", description: "Also completed and verified tasks (when status isn't given)." },
        assignee: { type: "string", minLength: 1, maxLength: 100, description: "Only tasks assigned to this person (their name on the team)." },
        due: { type: "string", enum: ["overdue", "today", "week", "none"], description: "overdue, due today, due within 7 days, or no due date." },
        floor: { type: "string", minLength: 1, maxLength: 100, description: "Only tasks on this floor (needs job_id)." },
        pin_id: schemas.id("Only tasks linked to this device (needs job_id)."),
        text: { type: "string", maxLength: 100, description: "Words in the title, description, room, category, assignee or tags; \"#12\" for a number." },
        limit: schemas.limit(200, 50),
        offset: schemas.offset,
      },
      additionalProperties: false,
    },
    annotations: { title: "List tasks", ...ro },
    run: listTasks,
  },
  {
    name: "get_task",
    title: "Get a task",
    description: "One task with everything: description, status, priority, assignee, watchers, dates, floor, room, linked pin, its checklist, linked photos (with links), comments and history.",
    inputSchema: byId("task_id", "The task's id (from list_tasks or search)."),
    annotations: { title: "Get a task", ...ro },
    run: getTask,
  },
  {
    name: "add_task",
    title: "Add a task",
    description:
      "Add a task (punch item, issue, to-do) to a job, numbered like the app's (#13). Optionally assign it to a team member (by name), give a due date, priority, category and room, and place it: on a floor at x/y (fractions of the plan image from the top-left, as get_floor_plan uses), or on a device with pin_id (its floor, spot and room). Calling again with the same request_id returns the same task instead of adding another. Nothing is deleted or sent.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        request_id: requestId,
        title: { type: "string", minLength: 1, maxLength: 200, description: "What needs doing, short." },
        description: { type: "string", maxLength: 4000 },
        floor: { type: "string", minLength: 1, maxLength: 100, description: "The floor it's on: id or name." },
        x: { type: "number", minimum: 0, maximum: 1, description: "Across the plan image, 0 = left edge, 1 = right edge." },
        y: { type: "number", minimum: 0, maximum: 1, description: "Down the plan image, 0 = top, 1 = bottom." },
        pin_id: schemas.id("A device the task is about (from list_pins or get_floor_plan)."),
        room: { type: "string", maxLength: 100 },
        assignee: { type: "string", minLength: 1, maxLength: 100, description: "A team member's name (first name is enough when only one person has it)." },
        due: schemas.day("Due date"),
        priority: { type: "string", enum: ["high", "medium", "low"] },
        category: { type: "string", maxLength: 60, description: "Trade or kind, e.g. Electrical, Low voltage." },
      },
      required: ["job_id", "request_id", "title"],
      additionalProperties: false,
    },
    annotations: { title: "Add a task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: addTask,
  },
  {
    name: "list_photos",
    title: "List a job's photos",
    description:
      "A job's photos and videos, newest first: id, photo or video (with length), when and by whom, caption, tags, room, floor, linked device, GPS position, before photo, comment count and a link. Filter by tag(s), device (pin_id), room, kind, date range or words. Metadata only: use get_photo to look at one.",
    inputSchema: job({
      tag: { type: "string", minLength: 1, maxLength: 60, description: "Only photos with this tag." },
      tags: { type: "array", maxItems: 10, items: { type: "string", minLength: 1, maxLength: 60 }, description: "Only photos with all of these tags." },
      pin_id: schemas.id("Only photos linked to this device."),
      room: { type: "string", minLength: 1, maxLength: 100 },
      kind: { type: "string", enum: ["photo", "video"] },
      since: schemas.day("Taken on or after"),
      until: schemas.day("Taken on or before"),
      text: { type: "string", maxLength: 100, description: "Words in the caption, room, tags or author." },
      limit: schemas.limit(200, 50),
      offset: schemas.offset,
    }),
    annotations: { title: "List a job's photos", ...ro },
    run: listPhotos,
  },
  {
    name: "get_photo",
    title: "Look at a photo",
    description:
      "One photo's details and comments, plus the picture itself as an image (a video's poster frame; the clip is never sent) when it is at most 3 MB and a JPEG, PNG, WebP or GIF.",
    inputSchema: byId("photo_id", "The photo's id (from list_photos, get_task or get_checklist)."),
    annotations: { title: "Look at a photo", ...ro },
    run: getPhoto,
  },
  {
    name: "list_checklists",
    title: "List a job's checklists",
    description: "A job's checklists (pre-wire, trim-out, rack, final walkthrough…): items done of total, % and items still missing a required photo.",
    inputSchema: job(),
    annotations: { title: "List a job's checklists", ...ro },
    run: listChecklists,
  },
  {
    name: "get_checklist",
    title: "Get a checklist",
    description: "One checklist's items: text, ticked, complete (ticked and photo taken when one is needed), who and when, note, assignee, due date and photo count.",
    inputSchema: byId("checklist_id", "The checklist's id (from list_checklists)."),
    annotations: { title: "Get a checklist", ...ro },
    run: getChecklist,
  },
  {
    name: "list_daily_logs",
    title: "List daily logs",
    description: "A job's daily logs, newest first: date, title, author, signed or not, weather, crew size, man-hours, delay hours, safety incident, the start of the text and photo count. Filter by date range or words.",
    inputSchema: job({ since: schemas.day("On or after"), until: schemas.day("On or before"), text: { type: "string", maxLength: 100 }, limit: schemas.limit(100, 30), offset: schemas.offset }),
    annotations: { title: "List daily logs", ...ro },
    run: listDailyLogs,
  },
  {
    name: "get_daily_log",
    title: "Get a daily log",
    description: "One daily log in full: the text, and the daily report (weather, crew and hours, work done per floor or area, deliveries, equipment, delays, safety, visitors, signature).",
    inputSchema: byId("log_id", "The log's id (from list_daily_logs)."),
    annotations: { title: "Get a daily log", ...ro },
    run: getDailyLog,
  },
  {
    name: "add_job_note",
    title: "Add a note to the daily log",
    description:
      "Add a note to a job's daily log for a day, as a new log entry by the person (existing logs, signed or not, are never changed). Use for site notes the person dictates. date defaults to today in UTC; pass the person's own date when you know it. Calling again with the same request_id returns the same entry.",
    inputSchema: job(
      {
        request_id: requestId,
        text: { type: "string", minLength: 1, maxLength: 8000, description: "The note." },
        date: schemas.day("The day it's about"),
        title: { type: "string", maxLength: 120, description: "A short title (optional)." },
      },
      ["job_id", "request_id", "text"],
    ),
    annotations: { title: "Add a note to the daily log", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: addJobNote,
  },
  {
    name: "list_forms",
    title: "List a job's forms",
    description: "A job's forms and inspections (draft or submitted): name, category (inspection, test, T&M, safety), answered fields of total, required fields still missing, who submitted and when, and a link.",
    inputSchema: job({ status: { type: "string", enum: ["draft", "submitted"] } }),
    annotations: { title: "List a job's forms", ...ro },
    run: listForms,
  },
  {
    name: "get_form",
    title: "Get a form",
    description: "One form's answers, field by field (headings, label, answer; tables as rows, photos and signatures summarized, worked-out totals filled in).",
    inputSchema: byId("form_id", "The form's id (from list_forms)."),
    annotations: { title: "Get a form", ...ro },
    run: getForm,
  },
  {
    name: "list_rfis",
    title: "List RFIs",
    description: "RFIs (requests for information to the GC, architect or owner) on one job or across every job: number (RFI-007), subject, status, who it's waiting on, priority, due date and overdue, recipient, cost and schedule impact, sent and answered dates. Void ones only when status is void.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: optionalJob,
        status: { type: "string", enum: ["draft", "open", "answered", "closed", "void"] },
        overdue: { type: "boolean", description: "Only open RFIs past their due date." },
        limit: schemas.limit(200, 50),
        offset: schemas.offset,
      },
      additionalProperties: false,
    },
    annotations: { title: "List RFIs", ...ro },
    run: listRfis,
  },
  {
    name: "get_rfi",
    title: "Get an RFI",
    description: "One RFI in full: question, our suggested answer, the answer and who gave it, recipient and cc, impacts, dates, linked device, task and photos.",
    inputSchema: byId("rfi_id", "The RFI's id (from list_rfis or search)."),
    annotations: { title: "Get an RFI", ...ro },
    run: getRfi,
  },
  {
    name: "get_schedule",
    title: "Get the schedule",
    description:
      "The schedule look-ahead: phases (pre-wire, rough-in, trim…) on one job or across every job that touch this week through the coming weeks, with dates, status (done, late, behind, active, upcoming), progress, crew, planned hours, what each follows and notes. With job_id and all: true, the job's whole schedule and its % done.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: optionalJob,
        weeks: { type: "integer", minimum: 1, maximum: 12, default: 3, description: "How many weeks ahead (from Monday of this week)." },
        all: { type: "boolean", description: "With job_id: every item, not just the look-ahead." },
        today: schemas.day("The person's today (default: today in UTC)"),
      },
      additionalProperties: false,
    },
    annotations: { title: "Get the schedule", ...ro },
    run: getSchedule,
  },
  {
    name: "list_files",
    title: "List a job's files",
    description: "Files attached to a job (permits, spec sheets, contracts…): name, type, size and when added, with a link to the job's Files. Contents aren't read.",
    inputSchema: job({ text: { type: "string", maxLength: 100, description: "Words in the file name." } }),
    annotations: { title: "List a job's files", ...ro },
    run: listFiles,
  },
];
