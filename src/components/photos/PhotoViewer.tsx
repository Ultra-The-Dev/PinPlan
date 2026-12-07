"use client";
// One photo, big: mark-up, caption, tags, where it is on the plan, before/after, who/when/where, comments.
import { CheckSquare, ChevronLeft, ChevronRight, Columns2, Download, ListPlus, MapPin, MessageSquare, PenLine, Sparkles, Trash, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { toast } from "@/lib/toast";
import { useEffect, useMemo, useRef, useState } from "react";
import { db, newId, nowIso } from "@/lib/db";
import { downloadBlob } from "@/lib/download";
import { commentTask, tagOptions, teamNames } from "@/lib/fieldDocs";
import { mapsLink, renderPhoto } from "@/lib/photos";
import { useEditor } from "@/lib/store";
import { useTeam } from "@/lib/team";
import { commentPlanTask, createdFromComment, isClosed, newTask, statusInfo, taskFromComment } from "@/lib/tasks";
import type { Photo, PhotoComment } from "@/lib/types";
import { useBlobUrl } from "@/lib/useImage";
import { useMe } from "@/lib/useMe";
import { PersonSelect } from "../tasks/TaskUi";
import { useProjectTasks, useTasks } from "../tasks/taskStore";
import AnnotationSvg from "./AnnotationSvg";
import Annotator from "./Annotator";
import { AI_ENABLED } from "@/lib/features";
import { formatBytes, formatDuration, isVideo, videoFileName, videoPath } from "@/lib/video";
import { getSupabase, PLANS_BUCKET } from "@/lib/supabase";
import VideoPlayer from "./VideoPlayer";
import { fmtDate, useT } from "@/lib/i18n";

const when = (iso: string) => fmtDate(iso, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function PhotoImage({ photo, className = "" }: { photo: Photo; className?: string }) {
  const url = useBlobUrl(photo.imageId);
  const t = useT();
  return (
    <div className={`relative ${className}`} style={{ aspectRatio: `${photo.width || 4} / ${photo.height || 3}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt={photo.caption ?? t("Job photo")} className="h-full w-full object-contain" /> : <div className="h-full w-full animate-pulse bg-white/5" />}
      {!!photo.annotations?.length && <AnnotationSvg shapes={photo.annotations} w={photo.width} h={photo.height} />}
    </div>
  );
}

/** "Make task" form for one comment: a task on the job (src/lib/tasks.ts) with the photo attached, where the photo is. */
function MakeTask({ comment, photo, people, me, onDone }: { comment: PhotoComment; photo: Photo; people: string[]; me: string; onDone: () => void }) {
  const [text, setText] = useState(comment.text.trim());
  const [who, setWho] = useState("");
  const [due, setDue] = useState("");
  const [saving, setSaving] = useState(false);
  const t = useT();
  return (
    <form
      className="mt-2 space-y-2 rounded-lg bg-white p-2.5 ring-1 ring-slate-200"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving || !text.trim()) return;
        setSaving(true);
        try {
          const st = useTasks.getState();
          // Make sure the job's tasks are loaded, so the number continues the job's list.
          if (st.projectId !== comment.projectId) await st.load(comment.projectId);
          const at = nowIso();
          const tg = newTask({ id: newId(), projectId: comment.projectId, number: useTasks.getState().nextNumber(), ...taskFromComment(comment, photo, { text, assignee: who, due }) }, me, at, newId);
          const saved = await useTasks.getState().save({ ...tg, activity: [createdFromComment(comment.id, me, at, newId())] });
          toast(saved.assignee ? t("Task #{number} added for {name}", { number: saved.number, name: saved.assignee }) : t("Task #{number} added", { number: saved.number }), "success");
          onDone();
        } catch (err) {
          toast(t("Couldn't add the task: {error}", { error: (err as Error).message }), "error");
          setSaving(false);
        }
      }}
    >
      <input className="input h-11" aria-label={t("Task")} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">
          <span className="label">{t("Assign")}</span>
          <PersonSelect value={who} onChange={setWho} people={people} />
        </label>
        <label className="text-xs">
          <span className="label">{t("Due")}</span>
          <input type="date" className="input h-11" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <div className="flex gap-2">
        <button className="btn btn-brand h-11" disabled={!text.trim() || saving}>
          <ListPlus /> {saving ? t("Adding…") : t("Add task")}
        </button>
        <button type="button" className="btn btn-ghost h-11" onClick={onDone}>
          {t("Cancel")}
        </button>
      </div>
    </form>
  );
}

export default function PhotoViewer({ photos, startId, onClose }: { photos: Photo[]; startId: string; onClose: () => void }) {
  const { markers, photoComments, saveRow, removeRows, catalog, checklists, jobLogs, project } = useEditor();
  const all = useEditor((s) => s.photos);
  const members = useTeam((s) => s.members);
  const [id, setId] = useState(startId);
  const [marking, setMarking] = useState(false);
  const [compare, setCompare] = useState(false);
  const [comment, setComment] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [tasking, setTasking] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const t = useT();
  // Move focus into the viewer (keyboard and screen-reader users land on it) and give it back on close.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => prev?.focus?.();
  }, []);
  const i = Math.max(0, photos.findIndex((p) => p.id === id));
  const p = all.find((x) => x.id === photos[i]?.id) ?? photos[i];
  const comments = useMemo(() => photoComments.filter((c) => c.photoId === p?.id && !c.deleted), [photoComments, p?.id]);
  const options = useMemo(() => tagOptions(all), [all]);
  const { me } = useMe();
  const names = useMemo(() => teamNames({ photos: all, jobLogs, checklists, members }, me), [all, jobLogs, checklists, members, me]);
  const planTasks = useProjectTasks(project?.id);
  const before = p?.beforeId ? all.find((x) => x.id === p.beforeId && !x.deleted) : undefined;
  const after = p ? all.find((x) => x.beforeId === p.id && !x.deleted) : undefined;
  const pair = before ? { before, after: p } : after ? { before: p, after } : null;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // While marking up, keys belong to the editor (don't switch photos or close and lose the drawing).
      if (marking) return;
      if ((e.target as HTMLElement)?.closest("input,textarea,select")) return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setId(photos[Math.min(photos.length - 1, i + 1)]?.id ?? id);
      if (e.key === "ArrowLeft") setId(photos[Math.max(0, i - 1)]?.id ?? id);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [i, id, photos, onClose, marking]);

  if (!p) return null;
  const video = isVideo(p);
  const save = (patch: Partial<Photo>) => saveRow("photos", { ...p, ...patch });
  const addTag = (tg: string) => {
    const tag = tg.trim();
    if (tag && !(p.tags ?? []).includes(tag)) void save({ tags: [...(p.tags ?? []), tag] });
    setTagDraft("");
  };
  const typeName = (deviceTypeId: string) => catalog.find((d) => d.id === deviceTypeId)?.name ?? "";
  const others = all.filter((x) => x.id !== p.id && !x.deleted);

  /** The original clip: from this device, else downloaded from the cloud. */
  async function saveVideo(v: Photo) {
    try {
      const rec = v.videoId ? await db().images.get(v.videoId) : undefined;
      if (rec) return downloadBlob(rec.blob, videoFileName(v));
      const path = videoPath(v);
      const sb = getSupabase();
      if (!sb || !path) throw new Error(t("This video is on the device that recorded it."));
      const { data, error } = await sb.storage.from(PLANS_BUCKET).download(path);
      if (error || !data) throw new Error(t("This video is still uploading from the device that recorded it. Try again later."));
      downloadBlob(data, videoFileName(v));
    } catch (e) {
      toast(t("Couldn't save the video: {error}", { error: (e as Error).message }), "error");
    }
  }

  /** AI caption + tags; anything worth flagging is posted as a comment. */
  async function aiCaption() {
    setAiBusy(true);
    try {
      const rec = await db().images.get(p.imageId);
      if (!rec) throw new Error(t("Photo not on this device yet"));
      const small = await renderPhoto(rec.blob, null, 1024);
      const b64 = await new Promise<string>((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(small);
      });
      const m = markers.find((x) => x.id === p.markerId);
      const res = await apiFetch("/api/photos/describe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: b64, room: p.room ?? m?.room, device: m ? `${m.label} ${typeName(m.deviceTypeId)}` : undefined, existingTags: options.slice(0, 20) }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || t("Server returned {status}", { status: res.status }));
      // Read the photo fresh: it may have been edited (or the viewer moved on) while the AI was looking.
      const cur = useEditor.getState().photos.find((x) => x.id === p.id) ?? p;
      await saveRow("photos", { ...cur, caption: cur.caption?.trim() ? cur.caption : j.caption, tags: [...new Set([...(cur.tags ?? []), ...(j.tags as string[])])] });
      if ((j.issues as string[]).length) {
        const now = nowIso();
        await saveRow("photoComments", { id: newId(), projectId: p.projectId, photoId: p.id, author: "AI check", text: `Worth a look: ${(j.issues as string[]).join("; ")}`, createdAt: now, updatedAt: now });
      }
    } catch (e) {
      toast(t("AI caption: {error}", { error: (e as Error).message }), "error");
    } finally {
      setAiBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 lg:flex-row" role="dialog" aria-modal="true" aria-label={video ? t("Video") : t("Photo")}>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-3 sm:p-6">
        <button ref={closeRef} className="absolute top-3 left-3 z-10 rounded-full bg-black/40 p-2 text-white hover:bg-black/60" onClick={onClose} aria-label={t("Close")}>
          <X className="h-5 w-5" />
        </button>
        {i > 0 && (
          <button className="absolute left-3 z-10 rounded-full bg-black/40 p-2 text-white hover:bg-black/60" onClick={() => setId(photos[i - 1].id)} aria-label={t("Previous photo")}>
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        {i < photos.length - 1 && (
          <button className="absolute right-3 z-10 rounded-full bg-black/40 p-2 text-white hover:bg-black/60" onClick={() => setId(photos[i + 1].id)} aria-label={t("Next photo")}>
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
        {compare && pair ? (
          <div className="grid h-full w-full grid-cols-2 items-center gap-3">
            {[pair.before, pair.after].map((x, k) => (
              <div key={x.id} className="flex h-full flex-col items-center justify-center">
                <span className="mb-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold tracking-wide text-white uppercase">{k ? t("After") : t("Before")}</span>
                <PhotoImage photo={x} className="max-h-[80vh] w-full" />
              </div>
            ))}
          </div>
        ) : video ? (
          <VideoPlayer key={p.id} photo={p} className="max-h-full w-full max-w-full" />
        ) : (
          <PhotoImage photo={p} className="max-h-full w-full max-w-full" />
        )}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-xs text-white/80 tabular-nums">
          {i + 1} / {photos.length}
        </div>
      </div>

      <aside className="max-h-[48vh] w-full shrink-0 space-y-4 overflow-y-auto bg-white p-4 lg:max-h-none lg:w-[360px]">
        <div className="flex flex-wrap gap-2">
          {!video && (
          <button className="btn btn-sm btn-brand" onClick={() => setMarking(true)}>
            <PenLine /> {t("Mark up")}
          </button>
          )}
          {AI_ENABLED && !video && (
          <button className="btn btn-sm" disabled={aiBusy} onClick={() => void aiCaption()} title={t("Write a caption and tags with AI")}>
            <Sparkles /> {aiBusy ? t("Looking…") : t("AI caption")}
          </button>
          )}
          {pair && (
            <button className={`btn btn-sm ${compare ? "btn-on" : ""}`} onClick={() => setCompare((c) => !c)}>
              <Columns2 /> {t("Before / after")}
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={async () => {
              if (video) return void saveVideo(p);
              const rec = await db().images.get(p.imageId);
              if (rec) downloadBlob(await renderPhoto(rec.blob, p.annotations, 4096), `photo-${p.takenAt.slice(0, 10)}.jpg`);
            }}
          >
            <Download /> {t("Save")}
          </button>
          <button
            className="btn btn-sm btn-ghost text-slate-500 hover:text-red-600"
            onClick={async () => {
              if (!confirm(video ? t("Delete this video?") : t("Delete this photo?"))) return;
              const next = photos[i + 1] ?? photos[i - 1];
              await removeRows("photos", [p.id]);
              if (next) setId(next.id);
              else onClose();
            }}
          >
            <Trash /> {t("Delete")}
          </button>
        </div>

        <div className="text-sm text-slate-600">
          <div className="font-medium text-slate-900">{when(p.takenAt)}</div>
          <div>{p.takenBy ? t("by {name}", { name: p.takenBy }) : ""}</div>
          {video && (
            <div data-testid="video-details">
              {t("Video · {duration}", { duration: formatDuration(p.durationSec) })}
              {p.videoBytes ? ` · ${formatBytes(p.videoBytes)}` : ""}
            </div>
          )}
          {p.lat != null && p.lng != null && (
            <a className="mt-0.5 inline-flex items-center gap-1 text-brand-600 hover:underline" href={mapsLink(p.lat, p.lng)} target="_blank" rel="noreferrer">
              <MapPin className="h-3.5 w-3.5" /> {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
            </a>
          )}
        </div>

        <label className="block text-sm">
          <span className="label">{t("Caption")}</span>
          <textarea key={`cap${p.id}`} className="input min-h-16" defaultValue={p.caption ?? ""} placeholder={t("What does this show?")} onBlur={(e) => e.target.value !== (p.caption ?? "") && void save({ caption: e.target.value.trim() || null })} />
        </label>

        <div>
          <span className="label">{t("Tags")}</span>
          <div className="flex flex-wrap gap-1.5">
            {(p.tags ?? []).map((tg) => (
              <button key={tg} className="chip bg-brand-50 text-brand-700 hover:bg-red-50 hover:text-red-700" title={t("Remove tag")} aria-label={t("Remove tag {tag}", { tag: tg })} onClick={() => void save({ tags: (p.tags ?? []).filter((x) => x !== tg) })}>
                {tg} ×
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {options
              .filter((tg) => !(p.tags ?? []).includes(tg))
              .slice(0, 10)
              .map((tg) => (
                <button key={tg} className="chip bg-slate-100 text-slate-600 hover:bg-slate-200" onClick={() => addTag(tg)}>
                  + {tg}
                </button>
              ))}
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addTag(tagDraft);
            }}
          >
            <input className="input h-9" placeholder={t("New tag")} aria-label={t("New tag")} value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} />
            <button className="btn btn-sm" disabled={!tagDraft.trim()}>
              {t("Add")}
            </button>
          </form>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm">
            <span className="label">{t("Device")}</span>
            <select className="input h-9" value={p.markerId ?? ""} onChange={(e) => {
              const m = markers.find((x) => x.id === e.target.value);
              void save({ markerId: m?.id ?? null, sheetId: m?.sheetId ?? p.sheetId ?? null, room: m?.room || p.room || null });
            }}>
              <option value="">—</option>
              {[...markers].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} · {typeName(m.deviceTypeId)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="label">{t("Room")}</span>
            <input key={`room${p.id}`} className="input h-9" defaultValue={p.room ?? ""} placeholder={t("e.g. Kitchen")} onBlur={(e) => e.target.value !== (p.room ?? "") && void save({ room: e.target.value.trim() || null })} />
          </label>
        </div>

        <label className="block text-sm">
          <span className="label">{t("After photo of…")}</span>
          <select className="input h-9" value={p.beforeId ?? ""} onChange={(e) => void save({ beforeId: e.target.value || null })}>
            <option value="">{t("— not a before/after pair —")}</option>
            {others.map((x) => (
              <option key={x.id} value={x.id}>
                {fmtDate(x.takenAt)} · {x.caption || x.room || (x.tags ?? []).join(", ") || (isVideo(x) ? t("video") : t("photo"))}
              </option>
            ))}
          </select>
          {after && <span className="mt-1 block text-xs text-slate-500">{t("This is the “before” of a later photo.")}</span>}
        </label>

        <div>
          <span className="label flex items-center gap-1.5">
            <MessageSquare className="h-3.5 w-3.5" /> {t("Comments")}
          </span>
          <ul className="space-y-2">
            {comments.map((c) => {
              // Older comments were turned into punch-list items; newer ones into tasks.
              const legacy = commentTask(checklists, c);
              const planTask = legacy ? undefined : commentPlanTask(planTasks, c);
              const made = !!legacy || !!planTask;
              return (
                <li key={c.id} className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-slate-700">{c.author || "—"}</span> · {fmtDate(c.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    </span>
                    {legacy ? (
                      <span className={`inline-flex items-center gap-1 font-medium ${legacy.item.done ? "text-emerald-700" : "text-brand-600"}`} title={t("On “{name}”", { name: legacy.checklist.name })}>
                        <CheckSquare className="h-3.5 w-3.5" /> {legacy.item.done ? t("Task done") : t("Task")}
                      </span>
                    ) : planTask ? (
                      <span className={`inline-flex items-center gap-1 font-medium ${isClosed(planTask.status) ? "text-emerald-700" : "text-brand-600"}`} title={`${t(statusInfo(planTask.status).label)}${planTask.assignee ? ` · ${planTask.assignee}` : ""}`}>
                        <CheckSquare className="h-3.5 w-3.5" /> {isClosed(planTask.status) ? t("Task #{number} done", { number: planTask.number }) : t("Task #{number}", { number: planTask.number })}
                      </span>
                    ) : (
                      <button className="inline-flex min-h-11 items-center gap-1 px-1 font-medium text-brand-600 hover:underline" aria-expanded={tasking === c.id} onClick={() => setTasking(tasking === c.id ? null : c.id)}>
                        <ListPlus className="h-3.5 w-3.5" /> {t("Make task")}
                      </button>
                    )}
                  </div>
                  <div className="whitespace-pre-line">{c.text}</div>
                  {tasking === c.id && !made && <MakeTask key={c.id} comment={c} photo={p} people={names} me={me} onDone={() => setTasking(null)} />}
                </li>
              );
            })}
          </ul>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!comment.trim()) return;
              const now = nowIso();
              void saveRow("photoComments", { id: newId(), projectId: p.projectId, photoId: p.id, author: me, text: comment.trim(), createdAt: now, updatedAt: now });
              setComment("");
            }}
          >
            <input className="input h-9" placeholder={t("Add a comment")} aria-label={t("Add a comment")} value={comment} onChange={(e) => setComment(e.target.value)} />
            <button className="btn btn-sm" disabled={!comment.trim()}>
              {t("Post")}
            </button>
          </form>
        </div>
      </aside>

      {marking && (
        <Annotator
          imageId={p.imageId}
          width={p.width}
          height={p.height}
          shapes={p.annotations ?? []}
          onCancel={() => setMarking(false)}
          onSave={(shapes) => {
            // Save onto the photo that was marked up, read fresh (not whatever is showing now).
            const target = all.find((x) => x.id === p.id) ?? p;
            void saveRow("photos", { ...target, annotations: shapes.length ? shapes : null });
            setMarking(false);
          }}
        />
      )}
    </div>
  );
}
