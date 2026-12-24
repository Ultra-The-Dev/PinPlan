// The employee log page (/w?t=…) talks to this route. The link token is the only key: the database stays closed to anon
// (row-level security) and the server reads and writes with the service role, sending only crewView() (src/lib/crewLink.ts):
// the job address, plan images and per device its letter, type, label, room, cables, closet, notes and status. No
// prices, no client name or contact.
//   GET  ?t=<token>                         → the view, or 404 (unknown and stopped links look the same)
//   POST { t, name, ids: [...], checked }   → ticks (or unticks) those devices as run, stamped with the name and the
//                                             server's time, and answers the new view
// 501 when the server has no service key. A company whose subscription lapsed can still open its links but not tick.
// Plan images: only `<this link's project id>/<plain image name>` is ever signed (storagePath.ts).
import { clientIpKey, rateLimiter } from "@/lib/server/email";
import { readJsonLimited } from "@/lib/server/readBody";
import { sheetImagePath } from "@/lib/server/storagePath";
import { durableLimited, keyHash } from "@/lib/server/sendGuard";
import { serviceConfigured, serviceFetch, supabaseUrl } from "@/lib/server/supabaseAdmin";
import { assembleCatalog } from "@/lib/server/mcp/data";
import { editStampAfter } from "@/lib/server/mcp/pins";
import { markable } from "@/lib/installProgress";
import { CREW_TOKEN_RE, MAX_TICKS, crewBy, crewTick, crewView, type CrewSheet } from "@/lib/crewLink";
import { selectColumns, toLocal } from "@/lib/syncMap";
import type { Closet, Marker, Sheet } from "@/lib/types";

type Rec = Record<string, unknown>;

const HOUR = 60 * 60 * 1000;
const readsPerIp = rateLimiter(HOUR, 600);
const ticksPerIp = rateLimiter(HOUR, 600);
const ticksPerLink = rateLimiter(HOUR, 1200);
const SIGN_SECONDS = 60 * 60 * 12;
const MAX_BODY_BYTES = 64 * 1024;
const BUCKET = "plans";
const enc = encodeURIComponent;

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });
const notFound = () => json({ error: "This link isn't available. Ask the office for a new one.", code: "not_found" }, 404);

async function rows(path: string): Promise<Rec[]> {
  const r = await serviceFetch(path);
  if (!r.ok) throw new Error(`supabase ${r.status}`);
  return (await r.json()) as Rec[];
}

async function rpc<T>(name: string, args: Rec): Promise<T> {
  const r = await serviceFetch(`/rest/v1/rpc/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`rpc ${name}: ${r.status}`);
  return (await r.json()) as T;
}

interface Link {
  id: string;
  projectId: string;
  createdAt: string;
}

/** The active link behind a token on a job that still exists, or null. */
async function findLink(token: string): Promise<Link | null> {
  const r = (await rows(`/rest/v1/crew_links?id=eq.${enc(token)}&status=eq.active&select=id,project_id,created_at&limit=1`))[0];
  if (!r) return null;
  const p = (await rows(`/rest/v1/projects?id=eq.${enc(String(r.project_id))}&deleted=is.false&select=id&limit=1`))[0];
  return p ? { id: String(r.id), projectId: String(r.project_id), createdAt: String(r.created_at) } : null;
}

async function signPaths(paths: string[]): Promise<(string | null)[]> {
  if (!paths.length) return [];
  try {
    const r = await serviceFetch(`/storage/v1/object/sign/${BUCKET}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: SIGN_SECONDS, paths }),
    });
    if (!r.ok) return paths.map(() => null);
    const out = (await r.json()) as { path?: string; signedURL?: string | null }[];
    const base = `${supabaseUrl()}/storage/v1`;
    return paths.map((p) => {
      const hit = out.find((o) => o.path === p);
      return hit?.signedURL ? (hit.signedURL.startsWith("http") ? hit.signedURL : base + hit.signedURL) : null;
    });
  } catch {
    return paths.map(() => null);
  }
}

async function jobMarkers(projectId: string): Promise<{ marker: Marker; raw: Rec }[]> {
  const list = await rows(`/rest/v1/markers?project_id=eq.${enc(projectId)}&deleted=is.false&select=${selectColumns("markers")}&order=id.asc&limit=5000`);
  return list.map((raw) => ({ marker: toLocal("markers", raw) as unknown as Marker, raw }));
}

async function buildView(link: Link) {
  const pid = enc(link.projectId);
  const owner = await rpc<string | null>("billing_owner", { pid: link.projectId });
  const [projects, sheetRows, markers, closetRows, typeRows] = await Promise.all([
    rows(`/rest/v1/projects?id=eq.${pid}&select=address&limit=1`),
    rows(`/rest/v1/sheets?project_id=eq.${pid}&deleted=is.false&select=${selectColumns("sheets")}&order=sort_order.asc,page_number.asc&limit=200`),
    jobMarkers(link.projectId),
    rows(`/rest/v1/closets?project_id=eq.${pid}&deleted=is.false&select=id,name&limit=1000`),
    owner ? rows(`/rest/v1/device_types?owner_id=eq.${enc(owner)}&select=${selectColumns("deviceTypes")}&limit=2000`) : Promise.resolve([]),
  ]);
  const sheets = sheetRows.map((raw) => ({ sheet: toLocal("sheets", raw) as unknown as Sheet, path: sheetImagePath(link.projectId, raw) }));
  const urls = await signPaths(sheets.map((s) => s.path).filter((p): p is string => !!p));
  let i = 0;
  const crewSheets: CrewSheet[] = sheets.map(({ sheet, path }) => ({
    id: sheet.id,
    name: sheet.name,
    url: path ? (urls[i++] ?? null) : null,
    width: Number(sheet.width) || 0,
    height: Number(sheet.height) || 0,
  }));
  const { catalog } = assembleCatalog({ owner: owner ?? "", typeRows, typePrices: [], productRows: [], productPrices: [] });
  const closets = closetRows.map((r) => ({ id: String(r.id), name: String(r.name ?? "") }) as Pick<Closet, "id" | "name">);
  return crewView({
    address: typeof projects[0]?.address === "string" ? (projects[0].address as string) : "",
    sentAt: link.createdAt,
    sheets: crewSheets,
    markers: markers.map((m) => m.marker),
    types: catalog,
    closets,
  });
}

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("t")?.trim() ?? "";
  if (!CREW_TOKEN_RE.test(token)) return notFound();
  if (!serviceConfigured()) return json({ error: "Employee log links need cloud sync on this server.", code: "not_configured" }, 501);
  if (readsPerIp.limited(clientIpKey(req))) return json({ error: "Too many requests. Wait a few minutes and try again.", code: "rate_limited" }, 429);
  try {
    const link = await findLink(token);
    if (!link) return notFound();
    const view = await buildView(link);
    // When the crew first and last opened it (for the office's list). Never fails the page.
    const now = new Date().toISOString();
    await serviceFetch(`/rest/v1/crew_links?id=eq.${enc(link.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ last_opened_at: now }),
    }).catch(() => null);
    await serviceFetch(`/rest/v1/crew_links?id=eq.${enc(link.id)}&opened_at=is.null`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ opened_at: now }),
    }).catch(() => null);
    return json(view);
  } catch {
    return json({ error: "Couldn't load the job right now. Try again in a minute.", code: "unavailable" }, 502);
  }
}

/** Save one device's tick, only over the row as it was read (a change made meanwhile is read again, once). */
async function tickOne(projectId: string, id: string, checked: boolean, name: string, now: string, first: { marker: Marker; raw: Rec }): Promise<boolean> {
  let cur = first;
  for (let attempt = 0; attempt < 2; attempt++) {
    const next = crewTick(cur.marker.install, checked, name, now);
    if (!next) return false;
    const prev = String(cur.raw.updated_at ?? "");
    const r = await serviceFetch(`/rest/v1/markers?id=eq.${enc(id)}&project_id=eq.${enc(projectId)}&deleted=is.false&updated_at=eq.${enc(prev)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ install: next, updated_at: editStampAfter(prev, now) }),
    });
    if (!r.ok) throw new Error(`update markers: ${r.status}`);
    if (((await r.json()) as Rec[]).length) return true;
    const again = (await rows(`/rest/v1/markers?id=eq.${enc(id)}&project_id=eq.${enc(projectId)}&deleted=is.false&select=${selectColumns("markers")}&limit=1`))[0];
    if (!again) return false;
    cur = { marker: toLocal("markers", again) as unknown as Marker, raw: again };
  }
  return false;
}

export async function POST(req: Request) {
  const read = await readJsonLimited<{ t?: unknown; name?: unknown; ids?: unknown; checked?: unknown } | null>(req, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: "Invalid request.", code: read.status === 413 ? "payload_too_large" : "bad_request" }, read.status === 413 ? 413 : 400);
  const body = read.value && typeof read.value === "object" ? read.value : {};
  const token = typeof body.t === "string" ? body.t.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === "string" && /^[\w-]{1,64}$/.test(x)))] : [];
  if (!CREW_TOKEN_RE.test(token)) return notFound();
  if (!name || name.length > 60) return json({ error: "Type your name first, so the office knows who checked it.", code: "name_required" }, 400);
  if (!ids.length || ids.length > MAX_TICKS || typeof body.checked !== "boolean") return json({ error: "Invalid request.", code: "bad_request" }, 400);
  if (!serviceConfigured()) return json({ error: "Employee log links need cloud sync on this server.", code: "not_configured" }, 501);
  const ip = clientIpKey(req);
  if (ticksPerIp.limited(ip) || ticksPerLink.limited(token)) return json({ error: "Too many tries. Wait a few minutes and try again.", code: "rate_limited" }, 429);
  const [ipOver, linkOver] = await Promise.all([durableLimited(keyHash("crew-ip", ip), HOUR, 600), durableLimited(keyHash("crew-link", token), HOUR, 1200)]);
  if (ipOver === true || linkOver === true) return json({ error: "Too many tries. Wait a few minutes and try again.", code: "rate_limited" }, 429);

  try {
    const link = await findLink(token);
    if (!link) return notFound();
    const owner = await rpc<string | null>("billing_owner", { pid: link.projectId });
    if (!owner || (await rpc<boolean>("team_can_write", { owner })) !== true)
      return json({ error: "This job can't be updated right now. Ask the office.", code: "read_only" }, 403);
    const wanted = new Set(ids);
    const all = (await jobMarkers(link.projectId)).filter((m) => wanted.has(m.marker.id) && markable(m.marker));
    const now = new Date().toISOString();
    const by = crewBy(name);
    let changed = 0;
    for (let i = 0; i < all.length; i += 8) {
      const done = await Promise.all(all.slice(i, i + 8).map((m) => tickOne(link.projectId, m.marker.id, body.checked as boolean, by, now, m)));
      changed += done.filter(Boolean).length;
    }
    const view = await buildView(link).catch(() => null);
    return json({ ok: true, changed, view });
  } catch {
    return json({ error: "Couldn't save. Check your connection and try again.", code: "unavailable" }, 502);
  }
}
