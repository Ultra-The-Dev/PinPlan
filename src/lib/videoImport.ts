"use client";
// Adding a video to a job (Photos tab): read its length and size with a <video> element (the file is never read into
// memory or transcoded here), refuse clips over 2 minutes / 50 MB, grab a poster frame, store clip + poster locally.
// Both upload in the background with the sync queue (the clip after every row, src/lib/sync.ts).
import { newId, nowIso, saveImage } from "./db";
import { importPhoto } from "./photos";
import { PHOTO_THUMB, saveThumb, thumbFromSource } from "./thumbs";
import type { Photo } from "./types";
import { checkVideo, videoFields, videoMime, videoProblemText } from "./video";

const POSTER_MAX = 1280;

/** File inputs that take photos and job videos (checklist proof, install proof, the Photos tab). */
export const MEDIA_ACCEPT = "image/*,video/mp4,video/quicktime,video/x-m4v,.mp4,.mov,.m4v";

/** A photo or a video file as a job photo (a video becomes a Photo of kind "video"). */
export function importMedia(file: File, opts: Parameters<typeof importPhoto>[1]): Promise<Photo> {
  return file.type.startsWith("image/") || !videoMime(file.type, file.name) ? importPhoto(file, opts) : importVideo(file, opts);
}

/** A refused clip: `message` is English (translate with t()). */
export class VideoRefused extends Error {}

/** Length, picture size and a poster frame of a clip, read with a <video> element. Null fields when not readable. */
async function probe(file: Blob): Promise<{ durationSec: number | null; width: number; height: number; poster: HTMLCanvasElement | null }> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    const meta = await new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), 15_000);
      v.onloadedmetadata = () => done(true);
      v.onerror = () => done(false);
      v.src = url;
    });
    if (!meta) return { durationSec: null, width: 0, height: 0, poster: null };
    const durationSec = Number.isFinite(v.duration) ? v.duration : null;
    const width = v.videoWidth;
    const height = v.videoHeight;
    let poster: HTMLCanvasElement | null = null;
    if (width > 0 && height > 0) {
      // A frame a moment in (the very first one is often black).
      const at = Math.min(0.5, (durationSec ?? 1) / 2);
      const seeked = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 8_000);
        v.onseeked = () => (clearTimeout(timer), resolve(true));
        v.onerror = () => (clearTimeout(timer), resolve(false));
        try {
          v.currentTime = at;
        } catch {
          clearTimeout(timer);
          resolve(false);
        }
      });
      if (seeked || v.readyState >= 2) {
        const k = Math.min(1, POSTER_MAX / Math.max(width, height));
        const c = document.createElement("canvas");
        c.width = Math.round(width * k);
        c.height = Math.round(height * k);
        try {
          c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
          poster = c;
        } catch {
          poster = null;
        }
      }
    }
    return { durationSec, width, height, poster };
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}

/** A plain dark poster with a play mark, for a clip whose frame couldn't be drawn (it still plays). */
function placeholderPoster(width: number, height: number): HTMLCanvasElement {
  const w = width > 0 && height > 0 ? Math.min(POSTER_MAX, width) : 1280;
  const h = width > 0 && height > 0 ? Math.round((w * height) / width) : 720;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0F2340";
  ctx.fillRect(0, 0, w, h);
  const r = Math.min(w, h) * 0.12;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.beginPath();
  ctx.moveTo(w / 2 - r * 0.6, h / 2 - r);
  ctx.lineTo(w / 2 + r, h / 2);
  ctx.lineTo(w / 2 - r * 0.6, h / 2 + r);
  ctx.closePath();
  ctx.fill();
  return c;
}

/**
 * Save a video file as a job "photo" of kind video. Throws VideoRefused (English message) when the clip is too long,
 * too big, not a clip type we keep, or can't be read by this browser.
 */
export async function importVideo(
  file: File,
  opts: { projectId: string; author: string; position?: { lat: number; lng: number } | null; extra?: Partial<Photo> },
): Promise<Photo> {
  const mime = videoMime(file.type, file.name);
  const early = checkVideo({ mime, durationSec: 1, bytes: file.size });
  if (early) throw new VideoRefused(videoProblemText(early));
  const info = await probe(file);
  const problem = checkVideo({ mime, durationSec: info.durationSec, bytes: file.size });
  if (problem) throw new VideoRefused(videoProblemText(problem));
  const canvas = info.poster ?? placeholderPoster(info.width, info.height);
  const posterBlob: Blob = await new Promise((r, j) => canvas.toBlob((b) => (b ? r(b) : j(new Error("Couldn't make the video's preview"))), "image/jpeg", 0.85));
  // The clip, typed (a .mov picked from a library can come without a type).
  const clip = file.type === mime ? file : new Blob([file], { type: mime! });
  const videoId = await saveImage(clip, info.width, info.height);
  const imageId = await saveImage(posterBlob, canvas.width, canvas.height);
  try {
    await saveThumb(imageId, PHOTO_THUMB, await thumbFromSource(canvas, canvas.width, canvas.height, PHOTO_THUMB));
  } catch {
    /* made on first view instead */
  }
  const now = nowIso();
  return {
    id: newId(),
    projectId: opts.projectId,
    imageId,
    width: canvas.width,
    height: canvas.height,
    takenAt: file.lastModified ? new Date(file.lastModified).toISOString() : now,
    takenBy: opts.author,
    lat: opts.position?.lat ?? null,
    lng: opts.position?.lng ?? null,
    tags: [],
    ...videoFields({ videoId, mime: mime!, durationSec: info.durationSec!, bytes: file.size }),
    createdAt: now,
    updatedAt: now,
    ...opts.extra,
  };
}
