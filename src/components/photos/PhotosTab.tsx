"use client";
// Job → Photos: take or upload, grouped by day, filter by device (&device=, the device card's "N photos" on the plan) /
// tag / person / dates / text, select many to tag, set room or device, report or delete.
// Tiles show small previews (src/lib/thumbs.ts), newest first, a page at a time.
import { Camera, CheckSquare, CloudUpload, Columns2, FileText, ImagePlus, MapPin, MessageSquare, PenLine, Play, Search, SlidersHorizontal, Square, Tag, Trash, UserRound, Video, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { bulkEditPhotos, DEFAULT_AUTHOR, filterPhotos, photosByDay, roomOptions, tagOptions, tagsInUse, type PhotoBulkEdit } from "@/lib/fieldDocs";
import { currentPosition, firstPhotos, getAuthor, importPhoto, PHOTO_PAGE, setAuthor } from "@/lib/photos";
import { useEditor } from "@/lib/store";
import { useSyncStatus } from "@/lib/sync";
import { PHOTO_THUMB } from "@/lib/thumbs";
import { toast } from "@/lib/toast";
import type { Photo } from "@/lib/types";
import { useThumbUrl } from "@/lib/useImage";
import { usePendingUploadIds } from "@/lib/usePendingUploads";
import { formatDuration, isVideo, mediaFileId, videoMime } from "@/lib/video";
import { importVideo, MEDIA_ACCEPT, VideoRefused } from "@/lib/videoImport";
import PhotoViewer from "./PhotoViewer";
import PhotoReport from "./PhotoReport";
import DateRange from "./DateRange";
import MorePhotos from "./MorePhotos";
import UploadStatus from "../UploadStatus";
import { fmtDate, useT } from "@/lib/i18n";
import { tourAnchor } from "@/lib/tour/anchors";
import { withParam } from "@/lib/tabRoutes";

const GPS_KEY = "pinplan.photoLocation";
// Sentinel option values in the bulk-edit menus (never a real room or device id).
const NEW = "\u2063new";
const CLEAR = "\u2063clear";
const dayLabel = (day: string) =>
  fmtDate(`${day}T12:00:00`, { weekday: "long", month: "long", day: "numeric", year: new Date().getFullYear() === +day.slice(0, 4) ? undefined : "numeric" });

function Thumb({ photo, comments, selected, selecting, uploading, onOpen, onToggle }: { photo: Photo; comments: number; selected: boolean; selecting: boolean; uploading: boolean; onOpen: () => void; onToggle: () => void }) {
  const url = useThumbUrl(photo.imageId, PHOTO_THUMB);
  const t = useT();
  const video = isVideo(photo);
  return (
    <button
      className={`group relative aspect-square overflow-hidden rounded-xl bg-slate-100 ring-offset-2 transition ${selected ? "ring-2 ring-brand-500" : "hover:ring-2 hover:ring-slate-300"}`}
      onClick={selecting ? onToggle : onOpen}
      aria-label={
        selecting
          ? photo.caption
            ? t("Select photo: {caption}", { caption: photo.caption })
            : t("Select photo")
          : video
            ? t("Play video: {caption}", { caption: photo.caption || formatDuration(photo.durationSec) })
            : photo.caption || t("Open photo")
      }
      aria-pressed={selecting ? selected : undefined}
      data-video={video ? "1" : undefined}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url && <img src={url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
      {video && (
        <>
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white">
              <Play className="h-5 w-5 translate-x-px fill-current" />
            </span>
          </span>
          <span className="absolute top-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums" data-testid="video-duration">
            {formatDuration(photo.durationSec)}
          </span>
          {uploading && (
            <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-md bg-amber-500/90 px-1.5 py-0.5 text-[11px] font-medium text-white" title={t("Waiting to upload")}>
              <CloudUpload className="h-3 w-3" aria-hidden /> {t("Uploading")}
            </span>
          )}
        </>
      )}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/60 to-transparent px-1.5 pt-5 pb-1 text-[11px] text-white">
        {!!photo.annotations?.length && <PenLine className="h-3 w-3" />}
        {comments > 0 && (
          <span className="inline-flex items-center gap-0.5">
            <MessageSquare className="h-3 w-3" />
            {comments}
          </span>
        )}
        {photo.beforeId && <Columns2 className="h-3 w-3" />}
        {photo.lat != null && <MapPin className="h-3 w-3" />}
        <span className="ml-auto truncate">{photo.tags?.[0] ?? ""}</span>
      </div>
      {selecting && (
        <span className="absolute top-1.5 left-1.5 rounded-md bg-white/90 text-brand-600">{selected ? <CheckSquare className="h-5 w-5" /> : <Square className="h-5 w-5 text-slate-400" />}</span>
      )}
    </button>
  );
}

export default function PhotosTab() {
  const { project, photos, photoComments, markers, catalog, saveRow, removeRows, commit } = useEditor();
  const { email } = useSyncStatus();
  const [, bumpAuthor] = useState(0);
  const t = useT();
  // ?photo=<id> opens that photo (links from the company photo feed).
  const params = useSearchParams();
  const router = useRouter();
  // ?device=<marker id>: only that device's photos (from the plan); new photos taken here are linked to it.
  const deviceId = params.get("device");
  const clearDevice = () => router.replace(`/project?${withParam(params.toString(), "device", null)}`, { scroll: false });
  const [openId, setOpenId] = useState<string | null>(() => params.get("photo"));
  const [tags, setTags] = useState<string[]>([]);
  const [person, setPerson] = useState("");
  const [text, setText] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState(false);
  // Phones: search, dates, people and tags sit behind "Filter", so the photos show on the first screen.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [drag, setDrag] = useState(false);
  const [withGps, setWithGps] = useState(() => {
    try {
      return localStorage.getItem(GPS_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);

  const live = useMemo(() => photos.filter((p) => !p.deleted), [photos]);
  const shown = useMemo(
    () => filterPhotos(live, { tags, takenBy: person || null, text, from: from || null, to: to || null, markerId: deviceId }),
    [live, tags, person, text, from, to, deviceId],
  );
  const allGroups = useMemo(() => photosByDay(shown), [shown]);
  // A page at a time; changing a filter starts again from the newest.
  const filterKey = JSON.stringify([tags, person, text, from, to, deviceId]);
  const [page, setPage] = useState({ key: filterKey, n: PHOTO_PAGE });
  const limit = page.key === filterKey ? page.n : PHOTO_PAGE;
  const groups = useMemo(() => firstPhotos(allGroups, limit), [allGroups, limit]);
  const options = useMemo(() => tagOptions(live), [live]);
  const rooms = useMemo(() => roomOptions(live, markers), [live, markers]);
  const devices = useMemo(
    () =>
      markers
        .filter((m) => !m.deleted)
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
        .map((m) => ({ m, name: [m.label, catalog.find((d) => d.id === m.deviceTypeId)?.name].filter(Boolean).join(" · ") })),
    [markers, catalog],
  );
  // A video waits on its clip (its poster goes up first): counted once.
  const imageIds = useMemo(() => live.map(mediaFileId), [live]);
  const videoIds = useMemo(() => live.filter(isVideo).map(mediaFileId), [live]);
  const uploadingVideos = usePendingUploadIds(videoIds);
  const people = useMemo(() => [...new Set(live.map((p) => p.takenBy).filter((x): x is string => !!x))].sort(), [live]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of photoComments) if (!c.deleted) m.set(c.photoId, (m.get(c.photoId) ?? 0) + 1);
    return m;
  }, [photoComments]);
  const device = deviceId ? devices.find((d) => d.m.id === deviceId) : undefined;
  if (!project) return null;

  async function addFiles(files: FileList | File[] | null, justTaken = false) {
    const all = [...(files ?? [])];
    const list = all.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || !!videoMime(f.type, f.name));
    if (!list.length) {
      if (all.length) toast(t("Only photos and MP4 / MOV videos can be added here."), "error");
      return;
    }
    // Location: each photo's own GPS when it has it; for photos taken just now, the device's location (if allowed).
    const pos = withGps ? await currentPosition() : null;
    const author = getAuthor(email);
    let n = 0;
    let videos = 0;
    for (const [k, f] of list.entries()) {
      const asVideo = !f.type.startsWith("image/");
      setBusy(asVideo ? t("Adding video {n} of {total}…", { n: k + 1, total: list.length }) : t("Adding photo {n} of {total}…", { n: k + 1, total: list.length }));
      try {
        const recent = justTaken || Date.now() - f.lastModified < 5 * 60_000;
        const linked = device ? { extra: { markerId: device.m.id, sheetId: device.m.sheetId, room: device.m.room || null } } : {};
        const opts = { projectId: project!.id, author, position: recent ? pos : null, ...linked };
        const photo = asVideo ? await importVideo(f, opts) : await importPhoto(f, opts);
        await saveRow("photos", photo);
        if (asVideo) videos++;
        else n++;
      } catch (e) {
        toast(`${f.name}: ${e instanceof VideoRefused ? t(e.message) : (e as Error).message}`, "error");
      }
    }
    setBusy(null);
    if (n) toast(t.tn("{n} photo added", "{n} photos added", n), "success");
    if (videos) toast(t.tn("{n} video added. It uploads in the background.", "{n} videos added. They upload in the background.", videos), "success");
    // First geotagged photo puts the job on the map.
    const st = useEditor.getState();
    const gps = st.photos.find((p) => !p.deleted && p.lat != null && p.lng != null);
    if (st.project && st.project.lat == null && gps) await st.updateProject({ lat: gps.lat, lng: gps.lng });
  }

  // Filters set (the phone "Filter" button shows how many).
  const activeFilters = [tags.length > 0, !!person, !!text.trim(), !!(from || to)].filter(Boolean).length;
  const toggleTag = (tg: string) => setTags((ts) => (ts.includes(tg) ? ts.filter((x) => x !== tg) : [...ts, tg]));
  const toggleSel = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const selected = live.filter((p) => sel.includes(p.id));
  const selTags = tagsInUse(selected);

  /** One change to every selected photo, saved as a single undo step. */
  async function bulk(edit: PhotoBulkEdit, done: string) {
    const changed = bulkEditPhotos(live, sel, edit);
    if (!changed.length) return toast(t("Nothing to change — the selected photos already match"), "info");
    const byId = new Map(live.map((p) => [p.id, p]));
    await commit(changed.map((after) => ({ table: "photos" as const, before: byId.get(after.id) ?? null, after })));
    toast(t.tn("{label} ({n} photo)", "{label} ({n} photos)", changed.length, { label: done }), "success");
  }

  return (
    <div
      className="h-full overflow-auto"
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-end gap-3">
          <div className="mr-auto">
            <h2 className="page-title">{t("Photos")}</h2>
            <p className="mt-1 text-sm text-slate-500">
              {t.tn("{n} photo", "{n} photos", live.length)}
              <span className="max-sm:hidden"> · {t("each one keeps who took it, when and where. Drop photos anywhere on this page.")}</span>
            </p>
          </div>
          <input ref={fileRef} type="file" accept={MEDIA_ACCEPT} multiple className="hidden" data-testid="photo-file-input" onChange={(e) => void addFiles(e.target.files).then(() => (e.target.value = ""))} />
          <input ref={videoRef} type="file" accept="video/*" capture="environment" className="hidden" data-testid="video-capture-input" onChange={(e) => void addFiles(e.target.files, true).then(() => (e.target.value = ""))} />
          <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void addFiles(e.target.files, true).then(() => (e.target.value = ""))} />
          <label className="tap flex cursor-pointer items-center gap-2 text-sm text-slate-600" title={t("Add the device's location to photos taken now (photos with their own GPS keep it)")}>
            <input
              type="checkbox"
              className="accent-brand-600"
              checked={withGps}
              onChange={(e) => {
                setWithGps(e.target.checked);
                try {
                  localStorage.setItem(GPS_KEY, e.target.checked ? "on" : "off");
                } catch {
                  /* ignore */
                }
              }}
            />
            <MapPin className="h-4 w-4" /> {t("Location")}
          </label>
          <button
            className="btn btn-ghost btn-sm text-slate-600"
            title={t("The name stamped on the photos, comments and logs you add")}
            onClick={() => {
              const n = prompt(t("Your name (shown on your photos, comments and logs)"), getAuthor(email));
              if (n?.trim()) {
                setAuthor(n.trim());
                bumpAuthor((x) => x + 1);
                toast(t("Photos will show “{name}”", { name: n.trim() }), "success");
              }
            }}
          >
            <UserRound /> {getAuthor(email) === DEFAULT_AUTHOR ? t("Me") : getAuthor(email)}
          </button>
          <button className="btn" onClick={() => camRef.current?.click()} disabled={!!busy} {...tourAnchor("photos-take")}>
            <Camera /> {t("Take photo")}
          </button>
          <button className="btn" onClick={() => videoRef.current?.click()} disabled={!!busy} title={t("Record up to 2 minutes, e.g. the pre-wire before drywall")}>
            <Video /> {t("Record video")}
          </button>
          <button className="btn btn-brand" onClick={() => fileRef.current?.click()} disabled={!!busy} title={t("Photos, and videos up to 2 minutes and 50 MB")}>
            <ImagePlus /> {busy ?? t("Add photos")}
          </button>
        </div>
        <UploadStatus fileIds={imageIds} noun="photo" />

        {deviceId && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="chip h-10 gap-1.5 bg-brand-600 px-3 text-sm text-white" onClick={clearDevice} aria-label={t("Show photos of every device")} data-testid="photo-device-filter">
              {t("Device: {name}", { name: device?.name || "—" })}
              <X className="h-4 w-4" />
            </button>
            <span className="text-sm text-slate-500">{t.tn("{n} photo", "{n} photos", shown.length)}</span>
          </div>
        )}

        {live.length > 0 && (
          <div className="flex items-center gap-2 sm:hidden" data-testid="photo-filter-row">
            <button type="button" className={`btn h-11 ${filtersOpen || activeFilters ? "btn-on" : ""}`} onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersOpen} aria-controls="photo-filters">
              <SlidersHorizontal /> {t("Filter")}
              {activeFilters ? ` · ${activeFilters}` : ""}
            </button>
            <button className={`btn h-11 ${selecting ? "btn-on" : ""}`} aria-pressed={selecting} onClick={() => (setSelecting((s) => !s), setSel([]))}>
              <CheckSquare /> {selecting ? t("Done") : t("Select")}
            </button>
            <button className="btn h-11" onClick={() => setReport(true)}>
              <FileText /> {t("Report")}
            </button>
          </div>
        )}

        {live.length > 0 && (
          <div className={`card space-y-3 p-3 ${filtersOpen ? "" : "max-sm:hidden"}`} id="photo-filters">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input className="input h-9 pl-9" type="search" placeholder={t("Search captions, rooms, tags")} aria-label={t("Search photos")} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
              {people.length > 1 && (
                <select className="input h-9 w-auto" value={person} onChange={(e) => setPerson(e.target.value)} aria-label={t("Taken by")}>
                  <option value="">{t("Everyone")}</option>
                  {people.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              )}
              <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />
              <button className={`btn btn-sm max-sm:hidden ${selecting ? "btn-on" : ""}`} aria-pressed={selecting} onClick={() => (setSelecting((s) => !s), setSel([]))}>
                <CheckSquare /> {selecting ? t("Done") : t("Select")}
              </button>
              <button className="btn btn-sm max-sm:hidden" onClick={() => setReport(true)}>
                <FileText /> {t("Photo report")}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Tag className="mt-1 h-4 w-4 text-slate-400" />
              {options.slice(0, 16).map((tg) => (
                <button key={tg} className={`chip ${tags.includes(tg) ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`} aria-pressed={tags.includes(tg)} onClick={() => toggleTag(tg)}>
                  {tg}
                </button>
              ))}
              {(tags.length > 0 || person || text || from || to) && (
                <button className="chip bg-white text-slate-500 ring-1 ring-slate-200" onClick={() => (setTags([]), setPerson(""), setText(""), setFrom(""), setTo(""))}>
                  {t("Clear filters")}
                </button>
              )}
            </div>
          </div>
        )}

        {selecting && sel.length > 0 && (
          <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-pop">
            <span className="mr-auto font-medium">{t.tn("{n} selected", "{n} selected", sel.length)}</span>
            <select
              className="h-8 rounded-lg bg-white/10 px-2 text-sm"
              aria-label={t("Add a tag to the selected photos")}
              value=""
              onChange={async (e) => {
                const tg = e.target.value;
                if (!tg) return;
                for (const p of selected) if (!(p.tags ?? []).includes(tg)) await saveRow("photos", { ...p, tags: [...(p.tags ?? []), tg] });
                toast(t("Tagged {n} “{tag}”", { n: sel.length, tag: tg }), "success");
              }}
            >
              <option value="">{t("Add tag…")}</option>
              {options.map((tg) => (
                <option key={tg}>{tg}</option>
              ))}
            </select>
            {selTags.length > 0 && (
              <select
                className="h-8 rounded-lg bg-white/10 px-2 text-sm"
                value=""
                aria-label={t("Remove tag from selected")}
                onChange={(e) => {
                  const tg = e.target.value;
                  if (tg) void bulk({ kind: "removeTag", tag: tg }, t("Removed “{tag}”", { tag: tg }));
                }}
              >
                <option value="">{t("Remove tag…")}</option>
                {selTags.map((tg) => (
                  <option key={tg}>{tg}</option>
                ))}
              </select>
            )}
            <select
              className="h-8 max-w-40 rounded-lg bg-white/10 px-2 text-sm"
              value=""
              aria-label={t("Set room for selected")}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                if (v === CLEAR) return void bulk({ kind: "room", room: null }, t("Room cleared"));
                const room = v === NEW ? prompt(t.tn("Room for {n} photo", "Room for {n} photos", sel.length))?.trim() : v;
                if (room) void bulk({ kind: "room", room }, t("Room set to “{room}”", { room }));
              }}
            >
              <option value="">{t("Set room…")}</option>
              {rooms.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
              <option value={NEW}>{t("New room…")}</option>
              <option value={CLEAR}>{t("Clear room")}</option>
            </select>
            {devices.length > 0 && (
              <select
                className="h-8 max-w-44 rounded-lg bg-white/10 px-2 text-sm"
                value=""
                aria-label={t("Link selected to a device")}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return;
                  if (v === CLEAR) return void bulk({ kind: "device", marker: null }, t("Unlinked from devices"));
                  const d = devices.find((x) => x.m.id === v);
                  if (d) void bulk({ kind: "device", marker: d.m }, t("Linked to {name}", { name: d.name }));
                }}
              >
                <option value="">{t("Link to device…")}</option>
                {devices.map(({ m, name }) => (
                  <option key={m.id} value={m.id}>
                    {name}
                  </option>
                ))}
                <option value={CLEAR}>{t("No device")}</option>
              </select>
            )}
            <button className="btn btn-sm" onClick={() => setReport(true)}>
              <FileText /> {t("Report")}
            </button>
            <button
              className="btn btn-sm btn-danger"
              onClick={async () => {
                if (!confirm(t.tn("Delete {n} photo?", "Delete {n} photos?", sel.length))) return;
                await removeRows("photos", sel);
                setSel([]);
              }}
            >
              <Trash /> {t("Delete")}
            </button>
            <button className="btn btn-sm btn-ghost text-white" onClick={() => setSel([])} aria-label={t("Clear selection")}>
              <X />
            </button>
          </div>
        )}

        {live.length === 0 ? (
          <div className={`card flex flex-col items-center px-6 py-16 text-center ${drag ? "ring-2 ring-brand-500" : ""}`}>
            <Camera className="h-10 w-10 text-slate-300" />
            <p className="mt-3 font-medium">{t("No photos yet")}</p>
            <p className="mt-1 max-w-md text-sm text-slate-500">
              {t("Document the job: pre-wire before drywall, rack and closet, every device installed. Tag them, mark them up, link them to devices on the plan and send a photo report.")}
            </p>
            <div className="mt-5 flex gap-2">
              <button className="btn" onClick={() => camRef.current?.click()}>
                <Camera /> {t("Take photo")}
              </button>
              <button className="btn" onClick={() => videoRef.current?.click()}>
                <Video /> {t("Record video")}
              </button>
              <button className="btn btn-brand" onClick={() => fileRef.current?.click()}>
                <ImagePlus /> {t("Add photos")}
              </button>
            </div>
          </div>
        ) : shown.length === 0 ? (
          <p className="card p-8 text-center text-sm text-slate-500">{t("No photos match these filters.")}</p>
        ) : (
          groups.map((g) => (
            <section key={g.day}>
              <div className="mb-2 flex items-baseline gap-2 px-1">
                <h3 className="font-semibold">{dayLabel(g.day)}</h3>
                <span className="text-xs text-slate-400">{g.all.length}</span>
                {selecting && (
                  <button className="ml-auto text-xs font-medium text-brand-600" onClick={() => setSel((s) => [...new Set([...s, ...g.all.map((p) => p.id)])])}>
                    {t("Select day")}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {g.photos.map((p) => (
                  <Thumb key={p.id} photo={p} comments={counts.get(p.id) ?? 0} selected={sel.includes(p.id)} selecting={selecting} uploading={uploadingVideos.has(mediaFileId(p))} onOpen={() => setOpenId(p.id)} onToggle={() => toggleSel(p.id)} />
                ))}
              </div>
            </section>
          ))
        )}
        {shown.length > 0 && <MorePhotos remaining={shown.length - limit} onMore={() => setPage({ key: filterKey, n: limit + PHOTO_PAGE })} />}
        {markers.length > 0 && live.length > 0 && <p className="text-center text-xs text-slate-400">{t("Tip: open a photo and pick its device to see it from that device on the plan.")}</p>}
      </div>
      {openId && <PhotoViewer photos={shown} startId={openId} onClose={() => setOpenId(null)} />}
      {report && <PhotoReport photos={selected.length ? selected : shown} onClose={() => setReport(false)} />}
    </div>
  );
}
