// The Claude connector's plan tools (server-only): floors, the catalog, a floor's image and pins, adding pins,
// updating pins, deleting pins, and the job's product per device type. Built like the editor does it (src/lib/store.ts
// addMarkers / updateMarker / deleteMarkers, src/lib/labels.ts nextLabel, src/lib/products.ts withProductChoice) and
// written as the signed-in person through PostgREST (RLS, the lapsed-company lock, the stale-write guard), so devices
// pull the rows like any others. Deleting is soft (`deleted: true`), as everywhere in the app; add_pins never touches
// existing rows and update_pins never deletes.
import { CATEGORIES, DEFAULT_SETTINGS, MOUNTS } from "@/lib/catalog";
import { lineId } from "@/lib/documents";
import { money } from "@/lib/estimate";
import { estimateHomeRunFt, homeRunPoints } from "@/lib/geometry";
import { nextLabel } from "@/lib/labels";
import { markerQty, normalizeCount } from "@/lib/markerCount";
import { defaultCloset } from "@/lib/closetDefault";
import { loopPatch, reloopAfterDelete, wouldCircle } from "@/lib/loops";
import { cableSummary, cablesPatch, markerCables, productIdFor, productTitle, typeCables, withProductChoice } from "@/lib/products";
import { TABLES, toRemote } from "@/lib/syncMap";
import type { Takeoff } from "@/lib/takeoff";
import type { Closet, DeviceType, DocLine, Marker, Mount, PricingSettings, Product, Project, Sheet } from "@/lib/types";
import { companyOf, jobOrFail, requireOffice, roleOf, stableId, toBase64, type McpContext } from "./context";
import { ToolError } from "./data";
import { CONFIRM_NOTE, PREVIEW_NOTE } from "./confirm";
import { toolError, toolOk, type JsonSchema, type Tool, type ToolResult } from "./rpc";

export const MAX_PINS = 100;
/** Plan images larger than this aren't sent to Claude (base64 makes them a third bigger again). */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_ALTERNATIVES = 20;

const LED_NOTE = "LED strips and stair lights are drawn as runs (lines) on the plan in the Northpin app, not placed as pins.";

type LiveSheet = Sheet & { imagePath: string | null };

// ---------------------------------------------------------------- matching what the person said

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/wi-?fi/g, "wi fi")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean);
/** "cameras" matches "camera", "lights" matches "light". */
const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const hasAllWords = (hay: string, q: string) => {
  const h = new Set(words(hay).map(stem));
  const ws = words(q).map(stem);
  return ws.length > 0 && ws.every((w) => h.has(w));
};

/** The one match of the first stage that has any; several in a stage is ambiguous. */
function pick<T>(stages: ((x: T) => boolean)[], list: T[]): { one: T } | { many: T[] } | null {
  for (const test of stages) {
    const hits = list.filter(test);
    if (hits.length === 1) return { one: hits[0] };
    if (hits.length > 1) return { many: hits };
  }
  return null;
}

const typeLabel = (d: DeviceType) => `${d.id} (${d.symbol}, ${d.name})`;

/** A live device type by id, letter code, label prefix or name ("C", "W", "outdoor camera", "cam-indoor"). */
export function resolveType(text: string, catalog: DeviceType[], opts: { allowLed?: boolean } = {}): DeviceType {
  const live = catalog.filter((d) => !d.archived && !(d as { deleted?: boolean }).deleted);
  const q = text.trim();
  const lower = q.toLowerCase();
  const n = norm(q);
  const r = pick<DeviceType>(
    [
      (d) => d.id === q,
      (d) => d.symbol.toLowerCase() === lower,
      (d) => d.abbrev.toLowerCase() === lower,
      (d) => norm(d.name) === n,
      (d) => hasAllWords(d.name, q),
    ],
    live,
  );
  if (!r) throw new ToolError(`No device type matches "${q}". Use list_device_types to see the company's types and their letter codes.`, "invalid");
  if ("many" in r) throw new ToolError(`"${q}" matches more than one device type: ${r.many.slice(0, 10).map(typeLabel).join("; ")}. Use the type's id.`, "invalid");
  if (r.one.kind === "led" && !opts.allowLed) throw new ToolError(`${r.one.name}: ${LED_NOTE}`, "invalid");
  return r.one;
}

/** A product for this device type by id, brand + model, model, SKU or words of them. Archived ones only by id. */
export function resolveProduct(text: string, type: DeviceType, products: Product[]): Product {
  const mine = products.filter((p) => p.deviceTypeId === type.id && !p.deleted);
  const q = text.trim();
  const n = norm(q);
  const byId = mine.find((p) => p.id === q);
  if (byId) return byId;
  const open = mine.filter((p) => !p.archived);
  const r = pick<Product>(
    [(p) => norm(productTitle(p)) === n, (p) => norm(p.model) === n || (!!p.sku && norm(p.sku) === n), (p) => hasAllWords(`${productTitle(p)} ${p.sku ?? ""}`, q)],
    open,
  );
  const list = open.map((p) => `${p.id} (${productTitle(p)})`).slice(0, 15).join("; ");
  if (!r) {
    if (!open.length) throw new ToolError(`No products are set up for ${type.name} yet. Add them in the Northpin app's product list, or leave product out to use the job's default.`, "invalid");
    throw new ToolError(`No ${type.name} product matches "${q}". Products for ${type.name}: ${list}.`, "invalid");
  }
  if ("many" in r) throw new ToolError(`"${q}" matches more than one ${type.name} product: ${r.many.map((p) => `${p.id} (${productTitle(p)})`).slice(0, 10).join("; ")}. Use the product's id.`, "invalid");
  return r.one;
}

const ORDINALS: Record<string, string> = { first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", "1st": "1", "2nd": "2", "3rd": "3", "4th": "4", "5th": "5", "6th": "6" };
const FILLER = new Set(["floor", "floors", "level", "lvl", "fl", "flr", "story", "storey", "plan", "the"]);
const OUTSIDE = new Set(["outdoor", "outdoors", "outside", "exterior", "site", "yard"]);

/** "1st floor", "First floor", "Floor 1", "Level 1" → "1"; "Outdoors" / "Exterior" → "outdoor"; "Attic" → "attic". */
export function floorKey(name: string): string {
  const ws = words(name).map((w) => ORDINALS[w] ?? w);
  const kept = ws.filter((w) => !FILLER.has(w));
  if (kept.length === 1 && OUTSIDE.has(kept[0])) return "outdoor";
  return (kept.length ? kept : ws).join(" ");
}

/** A live floor by id, name (case-insensitive), sheet number, or the floor words above. */
export function resolveFloor(text: string, sheets: LiveSheet[]): LiveSheet {
  const q = text.trim();
  const n = norm(q);
  const k = floorKey(q);
  const r = pick<LiveSheet>(
    [(s) => s.id === q, (s) => norm(s.name) === n, (s) => !!s.number && norm(s.number) === n, (s) => !!k && floorKey(s.name) === k, (s) => !!s.title && norm(s.title) === n],
    sheets,
  );
  const list = sheets.map((s) => `${s.id} (${s.name || "Plan"})`).join("; ");
  if (!r) throw new ToolError(sheets.length ? `No floor matches "${q}". This job's floors: ${list}.` : "This job has no plans yet. Add the floor plans in the Northpin app first.", "not_found");
  if ("many" in r) throw new ToolError(`"${q}" matches more than one floor: ${r.many.map((s) => `${s.id} (${s.name})`).join("; ")}. Use the floor's id.`, "invalid");
  return r.one;
}

/** Where a sheet's current image is stored: `image_path` only when it is this image's (after a revision it can still
 *  name the old drawing; sync.ts trusts it the same way), else `<project>/<imageId>`. */
export function planImagePath(projectId: string, sheet: Pick<LiveSheet, "imageId" | "imagePath">): string {
  return sheet.imagePath && sheet.imagePath.endsWith(`/${sheet.imageId}`) ? sheet.imagePath : `${projectId}/${sheet.imageId}`;
}

// ---------------------------------------------------------------- placing

/** A closet of the job by id or name (case and spaces ignored). */
export function resolveCloset(value: string, closets: Closet[]): Closet {
  const v = value.trim();
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  const hit = closets.find((c) => c.id === v) ?? closets.find((c) => norm(c.name ?? "") === norm(v));
  if (hit) return hit;
  const names = closets.map((c) => `"${c.name || c.id}" (${c.id})`).join(", ");
  throw new ToolError(closets.length ? `no closet "${v}" on this job. Its closets: ${names}.` : "this job has no closets yet: add one in the app first.", "invalid");
}

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * Spots for pins without a position: a tidy row along the top edge of the sheet (inside 0.03–0.97), spaced so the
 * symbols and their labels don't overlap (the same distance in pixels across and down, whatever the sheet's shape),
 * continuing on new rows, skipping spots where a pin already sits (an earlier staging row, say).
 */
export function stagingSpots(count: number, sheet: Pick<Sheet, "width" | "height">, taken: { x: number; y: number }[]): { x: number; y: number }[] {
  const aspect = sheet.width > 0 && sheet.height > 0 ? sheet.width / sheet.height : 1;
  // About a symbol and a half apart at the zoom that fits the sheet on a phone, a label's height more down.
  const dx = 0.06;
  const dy = Math.min(0.25, Math.max(0.03, 0.08 * aspect));
  const y0 = Math.min(0.2, Math.max(0.04, 0.04 * aspect));
  const xs: number[] = [];
  for (let x = 0.04; x <= 0.96 + 1e-9; x += dx) xs.push(round4(x));
  const ys: number[] = [];
  for (let y = y0; y <= 0.97 + 1e-9; y += dy) ys.push(round4(y));
  const busy = [...taken];
  const free = (p: { x: number; y: number }) => !busy.some((t) => Math.abs(t.x - p.x) < dx * 0.6 && Math.abs(t.y - p.y) < dy * 0.6);
  const out: { x: number; y: number }[] = [];
  for (const y of ys) {
    for (const x of xs) {
      if (out.length >= count) return out;
      const p = { x, y };
      if (!free(p)) continue;
      out.push(p);
      busy.push(p);
    }
  }
  // A full sheet (hundreds of pins): stack the rest on the first row rather than fail.
  while (out.length < count) out.push({ x: xs[out.length % xs.length], y: ys[0] });
  return out;
}

/** The edit stamp the app gives a change (src/lib/db.ts editStamp): now, or just after the stored copy if that is newer. */
export function editStampAfter(prev: string | undefined, now: string): string {
  const p = Date.parse(prev ?? "");
  return Number.isFinite(p) && p >= Date.parse(now) ? new Date(p + 1).toISOString() : now;
}

// ---------------------------------------------------------------- output

function pinOut(m: Marker, project: Pick<Project, "productChoices">, typeById: Map<string, DeviceType>, products: Product[], sheetName?: Map<string, string>) {
  const d = typeById.get(m.deviceTypeId);
  const pid = productIdFor(m, project, products);
  const p = pid ? products.find((x) => x.id === pid) : undefined;
  return {
    id: m.id,
    ...(sheetName ? { floor: sheetName.get(m.sheetId) ?? m.sheetId } : {}),
    type_id: m.deviceTypeId,
    code: d?.symbol ?? null,
    type: d?.name ?? m.deviceTypeId,
    label: m.label || null,
    x: round4(m.x),
    y: round4(m.y),
    room: m.room || null,
    count: markerQty(m),
    tentative: !!m.tentative,
    mount: m.mount,
    notes: m.notes || null,
    product: p ? { id: p.id, name: productTitle(p), chosen_on: m.productId === p.id ? "pin" : "job" } : null,
    install_status: m.install?.status ?? null,
  };
}

const productOut = (p: Product, office: boolean) => ({
  id: p.id,
  brand: p.brand || null,
  model: p.model || null,
  name: productTitle(p),
  sku: p.sku || null,
  ...(office ? { unit_price: p.unitPrice, labor_price: p.laborPrice } : {}),
});

// ---------------------------------------------------------------- schemas

const jobId: JsonSchema = { type: "string", minLength: 1, maxLength: 64, description: "The job's id (from list_jobs)." };
const floor: JsonSchema = { type: "string", minLength: 1, maxLength: 100, description: 'The floor: its id (from list_floors) or name, e.g. "Attic", "2nd floor", "first floor", "Basement", "Outdoor".' };
const coord = (axis: "x" | "y"): JsonSchema => ({
  type: "number",
  minimum: 0,
  maximum: 1,
  description: axis === "x" ? "Across the plan image, as a fraction of its width: 0 = left edge, 1 = right edge." : "Down the plan image, as a fraction of its height: 0 = top edge, 1 = bottom edge.",
});
const productField: JsonSchema = { type: "string", minLength: 1, maxLength: 200, description: "The product to install: its id or name (brand + model, model or SKU) from list_device_types, for this device type." };
const mount: JsonSchema = { type: "string", enum: MOUNTS, description: "How it's mounted (default: the device type's)." };

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

interface PinInput {
  type: string;
  x?: number;
  y?: number;
  room?: string;
  label?: string;
  notes?: string;
  count?: number;
  tentative?: boolean;
  product?: string;
  mount?: Mount;
  closet?: string;
}

interface PinUpdate {
  pin_id: string;
  x?: number;
  y?: number;
  room?: string;
  label?: string;
  notes?: string;
  count?: number;
  tentative?: boolean;
  product?: string | null;
  type?: string;
  mount?: Mount;
  closet?: string | null;
  loop_from?: string | null;
}

/** What deleting these pins would do to spots looped from them (delete_pins preview). */
async function reloopPreview(ctx: McpContext, projectId: string, live: Marker[]) {
  if (!live.length) return {};
  const jobPins = await ctx.data.liveMarkers(projectId);
  const fixes = reloopAfterDelete(jobPins, live.map((m) => m.id));
  if (!fixes.length) return {};
  const label = (id: string | null | undefined) => (id ? (jobPins.find((p) => p.id === id)?.label || id) : null);
  return {
    looped_spots_would_change: fixes.map(([pin, patch]) => ({
      id: pin.id,
      label: pin.label || null,
      loop_from: patch.loopFrom ? { id: patch.loopFrom, label: label(patch.loopFrom) } : null,
      cables: patch.loopFrom ? [] : markerCables({ wireType: patch.wireType ?? "None", wires: patch.wires ?? null }),
    })),
  };
}

/** The pin a loop comes from: by id, else by label on the same floor (one match), never itself or one that loops from it. */
function resolveLoopSource(value: string, pin: Marker, jobPins: Marker[]): Marker {
  const v = value.trim();
  const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, " ");
  const onFloor = jobPins.filter((p) => p.sheetId === pin.sheetId && !p.deleted);
  const byId = jobPins.find((p) => p.id === v && !p.deleted);
  // The whole label, else its first word ("S14" for "S14 Master bed wall LED").
  let hits = byId ? [byId] : onFloor.filter((p) => p.label && norm(p.label) === norm(v));
  if (!hits.length) hits = onFloor.filter((p) => p.label && norm(p.label).split(" ")[0] === norm(v));
  if (hits.length > 1) throw new ToolError(`loop_from "${v}" matches ${hits.length} pins on this floor (${hits.map((p) => p.id).join(", ")}); give the pin id.`, "invalid");
  const src = hits[0];
  if (!src) throw new ToolError(`no pin "${v}" on this floor to loop from. Use list_pins to see the pins' ids and labels.`, "invalid");
  if (src.sheetId !== pin.sheetId) throw new ToolError(`loop_from "${v}" is on another floor; a loop stays on one floor.`, "invalid");
  if (src.id === pin.id) throw new ToolError("a pin can't loop from itself.", "invalid");
  if (wouldCircle(jobPins, pin.id, src.id)) throw new ToolError(`loop_from "${v}" already loops from this pin; that would make a circle.`, "invalid");
  return src;
}

/** A pin's id: the same for the same person, job, request_id and place in the list, so a retry finds the pins it made. */
export const pinId = (userId: string, jobIdArg: string, requestId: string, index: number) => stableId("northpin-mcp-pin", userId, jobIdArg, requestId, String(index));

async function catalogFor(ctx: McpContext, office: boolean) {
  const owner = await companyOf(ctx);
  return ctx.data.catalog(owner, office);
}

export const PIN_TOOLS: Tool<McpContext>[] = [
  {
    name: "list_floors",
    title: "List a job's floors",
    description:
      "The job's floors (plan sheets) in the app's order, e.g. Attic, 2nd floor, 1st floor, Basement, Outdoor: id, name, floor number, page, image size in pixels, whether the plan's scale is set (needed for cable lengths) and how many devices are placed on it.",
    inputSchema: { type: "object", properties: { job_id: jobId }, required: ["job_id"], additionalProperties: false },
    annotations: { title: "List a job's floors", ...ro },
    async run(args, ctx) {
      const project = await jobOrFail(ctx, String(args.job_id));
      const [sheets, markers] = await Promise.all([ctx.data.liveSheets(project.id), ctx.data.liveMarkers(project.id)]);
      const counts = new Map<string, number>();
      for (const m of markers) counts.set(m.sheetId, (counts.get(m.sheetId) ?? 0) + markerQty(m));
      return toolOk({
        job_id: project.id,
        floors: sheets.map((s, i) => ({
          id: s.id,
          name: s.name || "Plan",
          floor_number: i + 1,
          page: s.pageNumber ?? null,
          sheet_number: s.number || null,
          width_px: s.width,
          height_px: s.height,
          scale_set: !!(s.pxPerFt && s.pxPerFt > 0),
          scale: s.scaleLabel || null,
          device_count: counts.get(s.id) ?? 0,
        })),
      });
    },
  },
  {
    name: "list_device_types",
    title: "List device types and products",
    description:
      "The company's device catalog as the app shows it: each type's id, name, letter code drawn on the plan (C = indoor camera, OC = outdoor camera, W = Wi-Fi access point…), label prefix, category, default mount (exterior = outdoor), default cable, and the products available for it (brand + model, e.g. a specific access point). Prices are shown to the office only. Types with kind \"led\" are LED strips: they're drawn as runs on the plan in the app, not placed as pins.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: CATEGORIES.map((c) => c.id), description: "Only this category." },
        search: { type: "string", maxLength: 100, description: "Text to look for in the name, code or id." },
      },
      additionalProperties: false,
    },
    annotations: { title: "List device types and products", ...ro },
    async run(args, ctx) {
      const office = (await roleOf(ctx)) !== "tech";
      const { catalog, products } = await catalogFor(ctx, office);
      const q = str(args.search)?.trim() ?? "";
      const types = catalog
        .filter((d) => !d.archived && !(d as { deleted?: boolean }).deleted)
        .filter((d) => !args.category || d.category === args.category)
        .filter((d) => !q || d.id === q || d.symbol.toLowerCase() === q.toLowerCase() || d.abbrev.toLowerCase() === q.toLowerCase() || hasAllWords(`${d.name} ${d.id}`, q));
      return toolOk({
        device_types: types.map((d) => ({
          id: d.id,
          name: d.name,
          code: d.symbol,
          label_prefix: d.abbrev,
          category: d.category,
          kind: d.kind,
          ...(d.kind === "led" ? { note: LED_NOTE } : {}),
          unit: d.unit,
          default_mount: d.defaultMount,
          outdoor: d.defaultMount === "exterior",
          default_cable: cableSummary(typeCables(d)),
          ...(office ? { unit_price: d.unitPrice, labor_price: d.laborPrice } : {}),
          products: products.filter((p) => p.deviceTypeId === d.id && !p.archived).map((p) => productOut(p, office)),
        })),
      });
    },
  },
  {
    name: "get_floor_plan",
    title: "Get a floor plan",
    description:
      "One floor's plan image plus the devices (pins) already on it: id, type and letter code, x and y, room, label, count and product. Positions are fractions of the image: x from the left edge (0) to the right (1), y from the top (0) to the bottom (1). Look at the image to choose x/y for add_pins and update_pins.",
    inputSchema: { type: "object", properties: { job_id: jobId, floor }, required: ["job_id", "floor"], additionalProperties: false },
    annotations: { title: "Get a floor plan", ...ro },
    async run(args, ctx) {
      const project = await jobOrFail(ctx, String(args.job_id));
      const sheets = await ctx.data.liveSheets(project.id);
      const sheet = resolveFloor(String(args.floor), sheets);
      const [markers, cat] = await Promise.all([ctx.data.liveMarkers(project.id), catalogFor(ctx, false).catch(() => null)]);
      const typeById = new Map((cat?.catalog ?? []).map((d) => [d.id, d]));
      const pins = markers.filter((m) => m.sheetId === sheet.id).map((m) => pinOut(m, project, typeById, cat?.products ?? []));
      const image = sheet.imageId ? await ctx.data.planImage(planImagePath(project.id, sheet), MAX_IMAGE_BYTES) : ({ kind: "missing" } as const);
      const imageNote =
        image.kind === "ok"
          ? "The plan image follows. x/y are fractions of its width and height from the top-left corner."
          : image.kind === "too_big"
            ? `The plan image is too large to send (${(image.size / 1024 / 1024).toFixed(1)} MB). Place pins by room with add_pins without x/y (they go in a staging row) and drag them into place in the app.`
            : "The plan image isn't uploaded yet (the device that added the plan hasn't synced it). Pins can still be added without x/y; they go in a staging row.";
      const data = {
        job_id: project.id,
        floor: { id: sheet.id, name: sheet.name || "Plan", floor_number: sheets.indexOf(sheet) + 1, width_px: sheet.width, height_px: sheet.height, scale_set: !!(sheet.pxPerFt && sheet.pxPerFt > 0) },
        image: image.kind === "ok" ? "included" : image.kind,
        note: imageNote,
        pins,
      };
      const result = toolOk(data);
      if (image.kind === "ok") result.content.push({ type: "image", data: toBase64(image.bytes), mimeType: image.mime || "image/jpeg" });
      return result;
    },
  },
  {
    name: "add_pins",
    title: "Add pins to a floor plan",
    description:
      "Place new devices (pins) on one floor, as the person walks the job and describes it. Insert only: existing pins are never changed or removed. Each pin needs a type (id, letter code like C or W, or name like \"outdoor camera\"); x/y come from get_floor_plan's image (fractions from the top-left). Without x/y a pin goes in a tidy staging row along the top edge of the plan for the person to drag into place in the app. Labels number on like the app's (CAM-1-03) unless given. count 2–9999 makes one pin stand for that many devices. tentative marks it optional (client to decide, shown as ?). product picks the model for this pin (otherwise the job's choice for the type). closet sets where its cable runs (otherwise where the job's devices of that type on that floor run). LED strips are drawn as runs in the app, not pins. Calling again with the same request_id returns the same pins instead of adding more.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        floor,
        request_id: { type: "string", minLength: 1, maxLength: 100, description: "Any text you choose for this request (e.g. a UUID). Retrying with the same request_id returns the pins already added." },
        pins: {
          type: "array",
          maxItems: MAX_PINS,
          description: `The pins to add (1–${MAX_PINS}).`,
          items: {
            type: "object",
            properties: {
              type: { type: "string", minLength: 1, maxLength: 100, description: "Device type: id, letter code (C, W, OC…) or name." },
              x: coord("x"),
              y: coord("y"),
              room: { type: "string", maxLength: 100, description: "Room or area, e.g. Kitchen, Garage, Back yard." },
              label: { type: "string", maxLength: 40, description: "Label on the plan (default: numbered like CAM-1-03)." },
              notes: { type: "string", maxLength: 1000 },
              count: { type: "integer", minimum: 1, maximum: 9999, description: "How many devices this one pin stands for (default 1)." },
              tentative: { type: "boolean", description: "Optional / client to decide (shown as ?, priced as an optional line)." },
              product: productField,
              mount,
              closet: { type: "string", minLength: 1, maxLength: 100, description: "Home-run closet (where its cable runs): a closet id or name from get_job. Default: where the job's devices of this type on this floor run." },
            },
            required: ["type"],
            additionalProperties: false,
          },
        },
      },
      required: ["job_id", "floor", "request_id", "pins"],
      additionalProperties: false,
    },
    annotations: { title: "Add pins to a floor plan", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: addPins,
  },
  {
    name: "update_pins",
    title: "Update pins",
    description:
      "Change existing pins on a job: move them (x/y as fractions from the top-left), or set room, label, notes, count (1 = a normal pin), tentative, mount, product (id or name; null = the job's choice for the type) type (clears the pin's own product) or closet (where its cable runs; the home-run line follows). Only the fields given change; it never deletes (that is delete_pins). A pin the office verified can't be changed by a technician.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        updates: {
          type: "array",
          maxItems: MAX_PINS,
          description: `One entry per pin (1–${MAX_PINS}).`,
          items: {
            type: "object",
            properties: {
              pin_id: { type: "string", minLength: 1, maxLength: 64, description: "The pin's id (from get_floor_plan or add_pins)." },
              x: coord("x"),
              y: coord("y"),
              room: { type: "string", maxLength: 100 },
              label: { type: "string", maxLength: 40 },
              notes: { type: "string", maxLength: 1000 },
              count: { type: "integer", minimum: 1, maximum: 9999 },
              tentative: { type: "boolean" },
              product: { ...productField, description: `${productField.description} null = no product of its own (the job's choice for the type).` },
              type: { type: "string", minLength: 1, maxLength: 100, description: "A different device type (id, letter code or name)." },
              mount,
              closet: { type: "string", minLength: 1, maxLength: 100, description: "Home-run closet (where its cable runs): a closet id or name from get_job; null = none. Its home-run line follows." },
              loop_from: { type: "string", minLength: 1, maxLength: 100, description: "LED loop: the pin (id, label, or the label's first word such as S14; same floor) whose cable also feeds this spot. The spot then has no cable or home run of its own and the plan draws a line between them; null ends the loop (the spot gets its type's default cables back)." },
            },
            required: ["pin_id"],
            additionalProperties: false,
          },
        },
      },
      required: ["job_id", "updates"],
      additionalProperties: false,
    },
    annotations: { title: "Update pins", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: updatePins,
  },
  {
    name: "delete_pins",
    title: "Delete pins",
    description:
      `Delete pins (devices) from a job's plans, the same as deleting them in the app's editor: they leave the plan, the takeoff counts, the estimate and new quotes, and the home-run lines attached to them go too. Quotes already made keep their lines. The app has no undo for a delete made here: to bring a device back, add it again with add_pins (the answer lists each deleted pin's type, floor, place and room). A pin the office verified can't be deleted by a technician. Pins already deleted are reported, not an error. preview: true lists what would be deleted (pins and attached lines) without deleting. ${CONFIRM_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        pin_ids: {
          type: "array",
          maxItems: MAX_PINS,
          description: `The pins' ids (1–${MAX_PINS}, from get_floor_plan or list_pins).`,
          items: { type: "string", minLength: 1, maxLength: 64 },
        },
        reason: { type: "string", maxLength: 300, description: "Why they're being deleted (repeated in the answer; not stored)." },
        preview: { type: "boolean", description: "true: list exactly what would be deleted, and delete nothing." },
      },
      required: ["job_id", "pin_ids"],
      additionalProperties: false,
    },
    annotations: { title: "Delete pins", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: deletePins,
  },
  {
    name: "set_job_product",
    title: "Choose the job's product for a device type",
    description:
      "Set which product (brand + model) the job uses for a device type, e.g. a particular Wi-Fi access point for every W pin. Every pin of that type without its own product uses it, and the estimate prices it. product null clears the choice. For one pin only, use update_pins with product. To offer the client a cheaper or different product as well, use create_draft_quote with alternatives. Office only.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: jobId,
        type: { type: "string", minLength: 1, maxLength: 100, description: "Device type: id, letter code or name." },
        product: { ...productField, description: `${productField.description} null clears the job's choice.` },
      },
      required: ["job_id", "type"],
      additionalProperties: false,
    },
    annotations: { title: "Choose the job's product for a device type", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: setJobProduct,
  },
];

// ---------------------------------------------------------------- add_pins

async function addPins(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const requestId = String(args.request_id).trim();
  if (!requestId) return toolError("request_id can't be blank.");
  const input = (args.pins as PinInput[]) ?? [];
  if (!input.length) return toolError("pins is empty: give at least one pin.");
  for (const [i, p] of input.entries()) if ((p.x == null) !== (p.y == null)) return toolError(`pins[${i}]: give both x and y, or neither (then it goes in the staging row).`);

  const project = await jobOrFail(ctx, String(args.job_id));
  const [sheets, cat] = await Promise.all([ctx.data.liveSheets(project.id), catalogFor(ctx, false)]);
  const sheet = resolveFloor(String(args.floor), sheets);
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));
  // Everything is checked before anything is written.
  const resolved = input.map((p, i) => {
    try {
      const type = resolveType(p.type, cat.catalog);
      const product = p.product ? resolveProduct(p.product, type, cat.products) : null;
      return { p, type, product };
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`pins[${i}]: ${e.message}`, e.code);
      throw e;
    }
  });

  const ids = await Promise.all(input.map((_, i) => pinId(ctx.user.id, project.id, requestId, i)));
  const before = new Map((await ctx.data.markersByIds(ids)).map((m) => [m.id, m]));
  for (const [i, id] of ids.entries()) {
    const m = before.get(id);
    if (m && (m.projectId !== project.id || m.sheetId !== sheet.id || m.deviceTypeId !== resolved[i].type.id))
      return toolError("This request_id was already used for other pins. Use a new request_id.");
  }

  const missing = ids.map((id, i) => ({ id, i })).filter(({ id }) => !before.has(id));
  if (missing.length) {
    const [markers, closets] = await Promise.all([ctx.data.liveMarkers(project.id), ctx.data.liveClosets(project.id)]);
    const onSheet = markers.filter((m) => m.sheetId === sheet.id);
    const unplaced = missing.filter(({ i }) => input[i].x == null);
    const spots = stagingSpots(unplaced.length, sheet, [...onSheet, ...missing.filter(({ i }) => input[i].x != null).map(({ i }) => ({ x: input[i].x!, y: input[i].y! }))]);
    const spotFor = new Map(unplaced.map(({ i }, k) => [i, spots[k]]));
    // Check every given closet before anything is written.
    const given = new Map<number, Closet>();
    for (const { i } of missing) {
      const c = input[i].closet;
      if (c == null) continue;
      try {
        given.set(i, resolveCloset(c, closets));
      } catch (e) {
        if (e instanceof ToolError) return toolError(`pins[${i}]: ${e.message}`);
        throw e;
      }
    }
    const now = (ctx.now ?? (() => new Date()))().toISOString();
    const labelled: Pick<Marker, "sheetId" | "label">[] = [...markers];
    const rows: Marker[] = [];
    for (const { id, i } of missing) {
      const { p, type, product } = resolved[i];
      const closet = given.get(i) ?? defaultCloset(closets, sheet.id, type.id, [...markers, ...rows], (tid) => typeById.get(tid)?.category);
      const at = p.x != null && p.y != null ? { x: p.x, y: p.y } : spotFor.get(i)!;
      const label = p.label?.trim() || nextLabel(type, sheet, sheets, labelled);
      const m: Marker = {
        id,
        projectId: project.id,
        sheetId: sheet.id,
        deviceTypeId: type.id,
        x: round4(at.x),
        y: round4(at.y),
        label,
        room: p.room?.trim() ?? "",
        mount: p.mount ?? type.defaultMount,
        ...cablesPatch(typeCables(type)),
        closetId: closet?.id ?? null,
        productId: product?.id ?? null,
        count: normalizeCount(p.count),
        tentative: !!p.tentative,
        notes: p.notes?.trim() ?? "",
        photoId: null,
        createdAt: now,
        updatedAt: now,
      };
      labelled.push(m);
      rows.push(m);
    }
    await ctx.data.insertIfAbsent("markers", rows.map((m) => toRemote("markers", m as unknown as Record<string, unknown>)), "devices");
  }

  const after = new Map((await ctx.data.markersByIds(ids)).map((m) => [m.id, m]));
  const lost = ids.filter((id) => !after.has(id));
  if (lost.length) return toolError("Couldn't save the pins. Try again with the same request_id.");
  // "staged" only for pins made now: a retry's input says nothing about where earlier pins were put.
  const madeNow = new Set(missing.map(({ id }) => id));
  const pins = ids.map((id, i) => ({
    ...pinOut(after.get(id)!, project, typeById, cat.products),
    ...(madeNow.has(id) ? { staged: input[i].x == null } : {}),
    ...(after.get(id)!.deleted ? { deleted_in_app: true } : {}),
  }));
  const staged = pins.filter((p) => p.staged).length;
  const notes = [
    missing.length ? `Added ${missing.length} pin(s) to ${sheet.name || "the plan"}.` : "These pins were already added for this request_id; nothing new was added.",
    staged ? `${staged} pin(s) without a position are in a staging row along the top of the plan: drag them into place in the app (or move them with update_pins).` : null,
    pins.some((p) => p.deleted_in_app) ? "Some of them were deleted in the app since; they stay deleted." : null,
  ].filter(Boolean);
  return toolOk({ created: missing.length > 0, note: notes.join(" "), floor: { id: sheet.id, name: sheet.name || "Plan" }, pins, link: planLink(ctx.site, project.id) });
}

const planLink = (site: string, job: string) => `${site}/project?id=${encodeURIComponent(job)}&tab=plan`;

// ---------------------------------------------------------------- update_pins

const COLS = TABLES.markers.columns;

async function updatePins(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const updates = (args.updates as PinUpdate[]) ?? [];
  if (!updates.length) return toolError("updates is empty: give at least one pin.");
  const seen = new Set<string>();
  for (const u of updates) {
    if (seen.has(u.pin_id)) return toolError(`Pin ${u.pin_id} is listed twice. Put all its changes in one entry.`);
    seen.add(u.pin_id);
    if ("deleted" in u) return toolError("update_pins doesn't delete pins: use delete_pins.");
  }
  const project = await jobOrFail(ctx, String(args.job_id));
  const [role, cat, stored, jobClosets] = await Promise.all([
    roleOf(ctx),
    catalogFor(ctx, false),
    ctx.data.markersByIds(updates.map((u) => u.pin_id)),
    updates.some((u) => "closet" in u) ? ctx.data.liveClosets(project.id) : Promise.resolve([] as Closet[]),
  ]);
  // Loops are checked against the job's pins as this call leaves them (a loop set earlier in the list counts).
  const jobPins = updates.some((u) => "loop_from" in u) ? await ctx.data.liveMarkers(project.id) : [];
  const byId = new Map(stored.map((m) => [m.id, m]));
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));

  // Check every entry first: nothing is written when one of them is wrong.
  const plans: { before: Marker; after: Marker; patch: Record<string, unknown> }[] = [];
  const unchanged: string[] = [];
  for (const [i, u] of updates.entries()) {
    const fail = (text: string) => new ToolError(`updates[${i}] (${u.pin_id}): ${text}`, "invalid");
    const before = byId.get(u.pin_id);
    if (!before || before.projectId !== project.id) throw fail("no pin with this id on this job. Use get_floor_plan to see the pins.");
    if (before.deleted) throw fail("this pin was deleted in the app.");
    if (role === "tech" && before.install?.status === "verified") throw fail("the office verified this device, so only the owner or an admin can change it.");
    const after: Marker = { ...before };
    try {
      if (u.type !== undefined) {
        const t = resolveType(u.type, cat.catalog);
        if (t.id !== before.deviceTypeId) {
          after.deviceTypeId = t.id;
          after.productId = null; // as the app's Inspector does when the type changes
        }
      }
      if ("product" in u) {
        const t = typeById.get(after.deviceTypeId);
        if (u.product == null) after.productId = null;
        else if (!t) throw new ToolError("its device type isn't in the catalog, so no product can be chosen.", "invalid");
        else after.productId = resolveProduct(u.product, t, cat.products).id;
      }
      if ("closet" in u) after.closetId = u.closet == null ? null : resolveCloset(u.closet, jobClosets).id;
      if ("loop_from" in u) {
        const src = u.loop_from == null ? null : resolveLoopSource(u.loop_from, after, jobPins);
        if ((src?.id ?? null) !== (before.loopFrom ?? null)) Object.assign(after, loopPatch(src?.id ?? null, typeById.get(after.deviceTypeId)));
        const at = jobPins.findIndex((p) => p.id === after.id);
        if (at >= 0) jobPins[at] = { ...jobPins[at], loopFrom: after.loopFrom ?? null };
      }
    } catch (e) {
      if (e instanceof ToolError) throw fail(e.message);
      throw e;
    }
    if (u.x != null) after.x = round4(u.x);
    if (u.y != null) after.y = round4(u.y);
    if (u.room !== undefined) after.room = u.room.trim();
    if (u.label !== undefined) after.label = u.label.trim();
    if (u.notes !== undefined) after.notes = u.notes.trim();
    if (u.count !== undefined) after.count = normalizeCount(u.count);
    if (u.tentative !== undefined) after.tentative = u.tentative;
    if (u.mount !== undefined) after.mount = u.mount;
    const patch: Record<string, unknown> = {};
    for (const k of ["deviceTypeId", "productId", "x", "y", "room", "label", "notes", "count", "tentative", "mount", "closetId", "loopFrom", "wireType", "wires"] as const) {
      const a = after[k] ?? null;
      const b = before[k] ?? (k === "tentative" ? false : null);
      if (a !== b) patch[COLS[k]] = a;
    }
    if (!Object.keys(patch).length) unchanged.push(u.pin_id);
    else plans.push({ before, after, patch });
  }

  const now = (ctx.now ?? (() => new Date()))().toISOString();
  const saved: Marker[] = [];
  const conflicts: string[] = [];
  for (const pl of plans) {
    const updatedAt = editStampAfter(pl.before.updatedAt, now);
    const rows = await ctx.data.patch("markers", `id=eq.${encodeURIComponent(pl.before.id)}&project_id=eq.${encodeURIComponent(project.id)}`, { ...pl.patch, updated_at: updatedAt }, "devices");
    const row = rows[0];
    if (!row) throw new ToolError(`You can't change pin ${pl.before.id} on this job.${saved.length ? ` ${saved.length} pin(s) before it were saved.` : ""}`, "no_access");
    // The database keeps a newer copy (stale-write guard) instead of failing: check what it kept.
    if (Object.entries(pl.patch).some(([col, v]) => JSON.stringify(row[col] ?? null) !== JSON.stringify(v))) {
      conflicts.push(pl.before.id);
      continue;
    }
    saved.push({ ...pl.after, updatedAt: String(row.updated_at ?? updatedAt) });
  }

  // Keep attached home-run lines with their devices, as the app's updateMarker does.
  const moved = saved.filter((m) => {
    const b = byId.get(m.id)!;
    return b.x !== m.x || b.y !== m.y || !!b.tentative !== !!m.tentative || (b.closetId ?? null) !== (m.closetId ?? null) || (b.loopFrom ?? null) !== (m.loopFrom ?? null);
  });
  let homeRuns = 0;
  if (moved.length) {
    const [runs, closets, sheets, settings] = await Promise.all([
      ctx.data.homeRuns(project.id, moved.map((m) => m.id)),
      ctx.data.liveClosets(project.id),
      ctx.data.liveSheets(project.id),
      ctx.data.settings().catch(() => ({ pricing: DEFAULT_SETTINGS.pricing as PricingSettings })),
    ]);
    const pricing = { ...settings.pricing, ...(project.pricing ?? {}) } as PricingSettings;
    for (const run of runs) {
      const m = moved.find((x) => x.id === run.markerId);
      if (!m) continue;
      const closet = closets.find((c) => c.id === m.closetId);
      if (!closet || !markerCables(m).length) {
        // No closet or no cable any more (a looped spot): the line goes, as in the app.
        if ((m.closetId == null && run.closetId != null) || !markerCables(m).length) {
          await ctx.data.patch("runs", `id=eq.${encodeURIComponent(run.id)}&project_id=eq.${encodeURIComponent(project.id)}`, { deleted: true, updated_at: editStampAfter(run.updatedAt, now) }, "home runs");
          homeRuns++;
        }
        continue;
      }
      await ctx.data.patch(
        "runs",
        `id=eq.${encodeURIComponent(run.id)}&project_id=eq.${encodeURIComponent(project.id)}`,
        { closet_id: closet.id, sheet_id: m.sheetId, points: homeRunPoints(m, closet), measured_ft: estimateHomeRunFt(m, closet, sheets, pricing), tentative: !!m.tentative, updated_at: editStampAfter(run.updatedAt, now) },
        "home runs",
      );
      homeRuns++;
    }
  }

  const sheetName = new Map((await ctx.data.liveSheets(project.id).catch(() => [] as LiveSheet[])).map((s) => [s.id, s.name || "Plan"]));
  const out = saved.map((m) => pinOut(m, project, typeById, cat.products, sheetName));
  const note = [
    `Updated ${saved.length} pin(s).`,
    unchanged.length ? `${unchanged.length} already had those values.` : null,
    homeRuns ? `Updated ${homeRuns} attached home run(s) to follow their devices.` : null,
    conflicts.length ? `Not changed because someone changed them in the app at the same moment: ${conflicts.join(", ")}. Read them again and retry.` : null,
  ].filter(Boolean);
  return toolOk({ note: note.join(" "), updated: out, unchanged, not_changed: conflicts });
}

// ---------------------------------------------------------------- delete_pins

async function deletePins(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const ids = ((args.pin_ids as string[]) ?? []).map((x) => String(x).trim());
  if (!ids.length) return toolError("pin_ids is empty: give at least one pin.");
  if (new Set(ids).size !== ids.length) return toolError("A pin is listed twice in pin_ids.");
  const project = await jobOrFail(ctx, String(args.job_id));
  const [role, cat, stored] = await Promise.all([roleOf(ctx), catalogFor(ctx, false), ctx.data.markersByIds(ids)]);
  const byId = new Map(stored.map((m) => [m.id, m]));
  const typeById = new Map(cat.catalog.map((d) => [d.id, d]));

  // Check every pin first: nothing is deleted when one of them is wrong.
  const live: Marker[] = [];
  const already: string[] = [];
  for (const [i, id] of ids.entries()) {
    const m = byId.get(id);
    if (!m || m.projectId !== project.id) return toolError(`pin_ids[${i}] (${id}): no pin with this id on this job. Use get_floor_plan or list_pins to see the pins. Nothing was deleted.`);
    if (m.deleted) already.push(id);
    // A technician can't undo the office's verification (installProgress.ts canSetInstall), so can't delete it either.
    else if (role === "tech" && m.install?.status === "verified") return toolError(`pin_ids[${i}] (${id}): the office verified this device, so only the owner or an admin can delete it. Nothing was deleted.`);
    else live.push(m);
  }

  const sheetName = new Map((await ctx.data.liveSheets(project.id).catch(() => [] as LiveSheet[])).map((s) => [s.id, s.name || "Plan"]));
  const reason = str(args.reason)?.trim();
  if (args.preview === true) {
    const runs = await ctx.data.runsOfMarkers(project.id, live.map((m) => m.id));
    return toolOk({
      preview: true,
      note: `${PREVIEW_NOTE} They would leave the plan and the counts, the estimate and new quotes.`,
      ...(reason ? { reason } : {}),
      would_delete: live.map((m) => pinOut(m, project, typeById, cat.products, sheetName)),
      attached_runs_would_delete: runs.length,
      ...(await reloopPreview(ctx, project.id, live)),
      already_deleted: already,
      link: planLink(ctx.site, project.id),
    });
  }

  const now = (ctx.now ?? (() => new Date()))().toISOString();
  const deleted: Marker[] = [];
  const conflicts: string[] = [];
  for (const m of live) {
    const rows = await ctx.data.patch("markers", `id=eq.${encodeURIComponent(m.id)}&project_id=eq.${encodeURIComponent(project.id)}`, { deleted: true, updated_at: editStampAfter(m.updatedAt, now) }, "devices");
    const row = rows[0];
    if (!row) throw new ToolError(`You can't delete pin ${m.id} on this job.${deleted.length ? ` ${deleted.length} pin(s) before it were deleted.` : ""}`, "no_access");
    // The database kept a newer copy (stale-write guard): someone changed the pin at the same moment.
    if (row.deleted !== true) conflicts.push(m.id);
    else deleted.push(m);
  }

  // As the editor's deleteMarkers: every run attached to a deleted device goes with it (home runs and the like).
  let runs = 0;
  for (const run of await ctx.data.runsOfMarkers(project.id, deleted.map((m) => m.id))) {
    await ctx.data.patch("runs", `id=eq.${encodeURIComponent(run.id)}&project_id=eq.${encodeURIComponent(project.id)}`, { deleted: true, updated_at: editStampAfter(run.updatedAt, now) }, "runs");
    runs++;
  }

  // As the editors: spots looped from a deleted pin stay on the loop (loops.ts reloopAfterDelete).
  let relooped = 0;
  if (deleted.length) {
    const jobPins = await ctx.data.liveMarkers(project.id);
    const gone = deleted.map((m) => m.id);
    for (const [pin, patch] of reloopAfterDelete([...jobPins, ...deleted.filter((d) => !jobPins.some((p) => p.id === d.id))], gone)) {
      const cols: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) cols[COLS[k as keyof typeof COLS]] = v ?? null;
      await ctx.data.patch("markers", `id=eq.${encodeURIComponent(pin.id)}&project_id=eq.${encodeURIComponent(project.id)}`, { ...cols, updated_at: editStampAfter(pin.updatedAt, now) }, "devices");
      relooped++;
    }
  }

  const note = [
    deleted.length ? `Deleted ${deleted.length} pin(s): they're off the plan and out of the counts, the estimate and new quotes.` : "Nothing was deleted.",
    runs ? `Deleted ${runs} line(s) attached to them (home runs).` : null,
    relooped ? `Kept ${relooped} looped spot(s) on their loop (they now loop from the pin before, or took the zone's cable).` : null,
    already.length ? `Already deleted before: ${already.join(", ")}.` : null,
    conflicts.length ? `Not deleted because someone changed them in the app at the same moment: ${conflicts.join(", ")}. Read them again and retry.` : null,
    deleted.length ? "The app has no undo for this: to bring one back, add it again with add_pins." : null,
  ].filter(Boolean);
  return toolOk({
    note: note.join(" "),
    ...(reason ? { reason } : {}),
    deleted: deleted.map((m) => pinOut({ ...m, deleted: true }, project, typeById, cat.products, sheetName)),
    attached_runs_deleted: runs,
    already_deleted: already,
    not_deleted: conflicts,
    link: planLink(ctx.site, project.id),
  });
}

// ---------------------------------------------------------------- set_job_product

async function setJobProduct(args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  if (!("product" in args)) return toolError("product is required: a product id or name, or null to clear the job's choice.");
  await requireOffice(ctx, "Choosing the job's products is office work in Northpin (Money › Pricing), and your role on the team is technician. You can still set a product on single pins with update_pins.");
  const project = await jobOrFail(ctx, String(args.job_id));
  const cat = await catalogFor(ctx, true);
  const type = resolveType(String(args.type), cat.catalog, { allowLed: true });
  const product = args.product == null ? null : resolveProduct(String(args.product), type, cat.products);
  const current = project.productChoices?.[type.id] ?? null;
  const markers = (await ctx.data.liveMarkers(project.id)).filter((m) => m.deviceTypeId === type.id);
  const summary = (changed: boolean) => ({
    changed,
    job_id: project.id,
    type: { id: type.id, code: type.symbol, name: type.name },
    product: product ? productOut(product, true) : null,
    devices_using_it: markers.filter((m) => !m.productId).reduce((s, m) => s + markerQty(m), 0),
    devices_with_their_own_product: markers.filter((m) => !!m.productId).reduce((s, m) => s + markerQty(m), 0),
  });
  if ((product?.id ?? null) === current) return toolOk({ ...summary(false), note: "The job already uses that." });
  const choices = withProductChoice(project, type.id, product?.id ?? null);
  const now = (ctx.now ?? (() => new Date()))().toISOString();
  const rows = await ctx.data.patch("projects", `id=eq.${encodeURIComponent(project.id)}`, { product_choices: choices, updated_at: editStampAfter(project.updatedAt, now) }, "products");
  if (!rows[0]) return toolError("You can't change this job's products.");
  if (JSON.stringify(rows[0].product_choices ?? null) !== JSON.stringify(choices)) return toolError("Someone changed this job in the app at the same moment, so the product wasn't changed. Try again.");
  return toolOk({ ...summary(true), note: product ? `The job now uses ${productTitle(product)} for ${type.name}.` : `The job's product for ${type.name} is cleared.` });
}

// ---------------------------------------------------------------- quote options (create_draft_quote alternatives)

export interface AlternativeInput {
  type: string;
  product: string;
  note?: string;
}

export const OPTIONS_SECTION = "Options";

/**
 * Optional quote lines offering another product for a device type (a cheaper model, a different system), for the same
 * quantity as the job's plans: listed for the client but not counted in the total, like the app's optional items.
 * Priced the way the estimate prices a product (buildEstimate: material × markup, plus labor when labor is combined;
 * a separate optional labor line when it isn't).
 */
export function alternativeLines(
  input: AlternativeInput[],
  job: { project: Pick<Project, "productChoices">; catalog: DeviceType[]; products: Product[]; pricing: PricingSettings; takeoff: Takeoff; laborTaxable: boolean },
): DocLine[] {
  if (!input.length) return [];
  const mk = 1 + job.pricing.markupPct / 100;
  const combined = job.pricing.laborMode === "combined";
  const items: DocLine[] = [];
  for (const [i, a] of input.entries()) {
    try {
      const type = resolveType(a.type, job.catalog, { allowLed: true });
      const product = resolveProduct(a.product, type, job.products);
      const t = job.takeoff.total;
      const qty = type.kind === "led" ? (t.ledFt[type.id] ?? 0) + (t.ledTentativeFt[type.id] ?? 0) : (t.counts[type.id] ?? 0);
      if (!(qty > 0)) throw new ToolError(`the job has no ${type.name} on its plans, so there's nothing to offer an option for.`, "invalid");
      const chosenId = job.project.productChoices?.[type.id];
      const chosen = chosenId ? job.products.find((p) => p.id === chosenId && !p.deleted) : undefined;
      if (chosen?.id === product.id) throw new ToolError(`${productTitle(product)} is already the job's product for ${type.name}.`, "invalid");
      const unit = type.unit === "LF" ? "LF" : "each";
      const details = [`In place of ${chosen ? productTitle(chosen) : `the quoted ${type.name}`}, same quantity (${qty}${unit === "LF" ? " ft" : ""})`, a.note?.trim()].filter(Boolean).join(". ");
      items.push({
        id: lineId(),
        kind: "item",
        description: `Option: ${productTitle(product)} — ${type.name}${combined ? " — installed" : ""}`,
        details,
        sku: product.sku ?? null,
        qty,
        unit,
        unitPrice: money(combined ? product.unitPrice * mk + product.laborPrice : product.unitPrice * mk),
        taxable: true,
        optional: true,
      });
      if (!combined && product.laborPrice > 0)
        items.push({ id: lineId(), kind: "item", description: `Option: labor — ${productTitle(product)}`, qty, unit, unitPrice: money(product.laborPrice), taxable: job.laborTaxable, optional: true });
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`alternatives[${i}]: ${e.message}`, e.code);
      throw e;
    }
  }
  return [{ id: lineId(), kind: "section", description: OPTIONS_SECTION, qty: 0, unitPrice: 0, taxable: false }, ...items];
}
