// Job videos (pre-wire walk-throughs, cabling on record): a video is a Photo row with kind "video". Its image fields hold
// a poster frame made on the recording device; the clip itself is a file at <project>/<videoId> in the private "plans"
// bucket (which takes video/mp4 and video/quicktime up to 50 MB: supabase/migrations/20261125001000_access_guards.sql).
// The pure rules here are shared with ios/PinPlanCore/Sources/PinPlanCore/VideoRules.swift.
import { msg } from "./i18n/msg";
import type { Photo } from "./types";

/** Longest clip kept: 2 minutes (the camera stops there). A little over is allowed: cameras stop at 120.x s. */
export const MAX_VIDEO_SEC = 120;
const DURATION_SLACK_SEC = 1.5;
/** The storage bucket's per-file limit. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/** Clip types taken: what phones record and every browser can upload with its own type (storageTypes.ts). */
export const VIDEO_TYPES: readonly string[] = ["video/mp4", "video/quicktime", "video/x-m4v"];

export const isVideo = (p: Pick<Photo, "kind" | "videoId"> | null | undefined): boolean => !!p && p.kind === "video" && !!p.videoId;

/** The file id a photo's upload is waiting on: the clip for a video, else the image. */
export const mediaFileId = (p: Pick<Photo, "kind" | "videoId" | "imageId">): string => (isVideo(p) && p.videoId ? p.videoId : p.imageId);

/** The clip's type from the file's own type, else its name; null when it isn't a clip type we keep. */
export function videoMime(type: string | null | undefined, name = ""): string | null {
  const t = (type ?? "").split(";")[0].trim().toLowerCase();
  if (VIDEO_TYPES.includes(t)) return t;
  if (!t || t === "application/octet-stream") {
    if (/\.mp4$/i.test(name)) return "video/mp4";
    if (/\.m4v$/i.test(name)) return "video/x-m4v";
    if (/\.mov$/i.test(name)) return "video/quicktime";
  }
  return null;
}

export type VideoProblem = "type" | "unreadable" | "too_long" | "too_big" | "empty";

/**
 * Whether a clip can be kept: a known type, a readable length of at most 2 minutes, at most 50 MB and not empty.
 * `durationSec` null/NaN means the browser couldn't read the clip (e.g. an HEVC .mov on a browser without HEVC).
 */
export function checkVideo(v: { mime: string | null; durationSec: number | null | undefined; bytes: number }): VideoProblem | null {
  if (!v.mime) return "type";
  if (!(v.bytes > 0)) return "empty";
  if (v.bytes > MAX_VIDEO_BYTES) return "too_big";
  const d = v.durationSec;
  if (d == null || !Number.isFinite(d) || d <= 0) return "unreadable";
  if (d > MAX_VIDEO_SEC + DURATION_SLACK_SEC) return "too_long";
  return null;
}

/** English message for a refused clip (translated by the caller with t()). */
export function videoProblemText(p: VideoProblem): string {
  switch (p) {
    case "type":
      return msg("Only MP4 and MOV videos can be added.");
    case "unreadable":
      return msg("This video can't be read here. Record it again, or save it as MP4 and add it.");
    case "too_long":
      return msg("Videos can be at most 2 minutes long. Trim it or record a shorter clip.");
    case "too_big":
      return msg("Videos can be at most 50 MB. Record a shorter clip or at a lower quality.");
    case "empty":
      return msg("This video is empty.");
  }
}

/** "0:42", "2:00", "1:05:09". */
export function formatDuration(sec: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** "12.4 MB" (for the viewer's details line). */
export function formatBytes(n: number | null | undefined): string {
  const b = Number(n) || 0;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

/** File name for "Save": video-2026-12-07.mp4 / .mov. */
export function videoFileName(p: Pick<Photo, "takenAt" | "videoMime">): string {
  const ext = p.videoMime === "video/quicktime" ? "mov" : p.videoMime === "video/x-m4v" ? "m4v" : "mp4";
  return `video-${p.takenAt.slice(0, 10)}.${ext}`;
}

/** Storage path of a video's clip (private "plans" bucket), like every job file: <project>/<file id>. */
export const videoPath = (p: Pick<Photo, "projectId" | "videoId">): string | null => (p.videoId ? `${p.projectId}/${p.videoId}` : null);

/** The fields a video adds to a Photo row (the rest is the poster frame's). */
export function videoFields(v: { videoId: string; mime: string; durationSec: number; bytes: number }): Pick<Photo, "kind" | "videoId" | "videoMime" | "durationSec" | "videoBytes"> {
  return { kind: "video", videoId: v.videoId, videoMime: v.mime, durationSec: Math.round(v.durationSec * 10) / 10, videoBytes: Math.round(v.bytes) };
}
