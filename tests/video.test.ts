// Job videos: a Photo row of kind "video" (src/lib/video.ts). Caps, sync mapping, upload state, reports and the report
// link's video route.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pdfVideoNote, readSnapshotVideo, snapshotVideo, videoBadge } from "@/lib/photoReport";
import { safeJobPath } from "@/lib/server/storagePath";
import { pendingUploadCount, pendingUploadIds, toLocal, toRemote } from "@/lib/syncMap";
import type { Photo } from "@/lib/types";
import { checkVideo, formatBytes, formatDuration, isVideo, MAX_VIDEO_BYTES, mediaFileId, videoFields, videoFileName, videoMime, videoPath, videoProblemText } from "@/lib/video";

const ts = "2026-12-07T10:00:00.000Z";
const photo = (over: Partial<Photo> = {}): Photo => ({ id: "ph1", projectId: "p1", imageId: "poster1", width: 1280, height: 720, takenAt: ts, createdAt: ts, updatedAt: ts, ...over });
const clip = photo({ kind: "video", videoId: "vid1", videoMime: "video/mp4", durationSec: 42.4, videoBytes: 12_345_678, tags: ["Pre-wire"], markerId: "m1", room: "Den" });

describe("video caps", () => {
  const ok = { mime: "video/mp4", durationSec: 60, bytes: 5_000_000 };
  it("takes MP4/MOV clips of at most 2 minutes and 50 MB", () => {
    expect(checkVideo(ok)).toBeNull();
    expect(checkVideo({ ...ok, durationSec: 120 })).toBeNull();
    // Cameras capped at 120 s hand back 120.x.
    expect(checkVideo({ ...ok, durationSec: 121 })).toBeNull();
    expect(checkVideo({ ...ok, durationSec: 122 })).toBe("too_long");
    expect(checkVideo({ ...ok, durationSec: 600 })).toBe("too_long");
    expect(checkVideo({ ...ok, bytes: MAX_VIDEO_BYTES })).toBeNull();
    expect(checkVideo({ ...ok, bytes: MAX_VIDEO_BYTES + 1 })).toBe("too_big");
    expect(checkVideo({ ...ok, bytes: 0 })).toBe("empty");
    expect(checkVideo({ ...ok, mime: null })).toBe("type");
  });
  it("refuses a clip whose length the browser can't read", () => {
    for (const d of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 0]) expect(checkVideo({ ...ok, durationSec: d }), String(d)).toBe("unreadable");
  });
  it("explains each refusal", () => {
    expect(videoProblemText("too_long")).toMatch(/2 minutes/);
    expect(videoProblemText("too_big")).toMatch(/50 MB/);
    expect(videoProblemText("type")).toMatch(/MP4 and MOV/);
  });
  it("knows clip types by type, else by name", () => {
    expect(videoMime("video/mp4")).toBe("video/mp4");
    expect(videoMime("video/QuickTime; codecs=hvc1")).toBe("video/quicktime");
    expect(videoMime("", "IMG_0001.MOV")).toBe("video/quicktime");
    expect(videoMime("application/octet-stream", "clip.m4v")).toBe("video/x-m4v");
    expect(videoMime("video/webm", "clip.webm")).toBeNull();
    expect(videoMime("video/x-msvideo", "clip.mp4")).toBeNull();
    expect(videoMime("image/jpeg", "x.jpg")).toBeNull();
  });
  it("formats lengths, sizes and file names", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(42.4)).toBe("0:42");
    expect(formatDuration(119.6)).toBe("2:00");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(null)).toBe("0:00");
    expect(formatBytes(12_345_678)).toBe("11.8 MB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(videoFileName(clip)).toBe("video-2026-12-07.mp4");
    expect(videoFileName({ ...clip, videoMime: "video/quicktime" })).toBe("video-2026-12-07.mov");
  });
});

describe("video model", () => {
  it("is a photo of kind video that names its clip", () => {
    expect(isVideo(clip)).toBe(true);
    expect(isVideo(photo())).toBe(false);
    expect(isVideo(photo({ kind: "video" }))).toBe(false); // no clip: shown as its picture
    expect(mediaFileId(clip)).toBe("vid1");
    expect(mediaFileId(photo())).toBe("poster1");
    expect(videoPath(clip)).toBe("p1/vid1");
    expect(videoFields({ videoId: "v", mime: "video/mp4", durationSec: 12.345, bytes: 99.6 })).toEqual({ kind: "video", videoId: "v", videoMime: "video/mp4", durationSec: 12.3, videoBytes: 100 });
  });

  it("round-trips the video fields through the sync mapping", () => {
    const remote = toRemote("photos", clip as unknown as Record<string, unknown>);
    expect(remote).toMatchObject({ kind: "video", video_id: "vid1", video_mime: "video/mp4", duration_sec: 42.4, video_bytes: 12_345_678, image_id: "poster1", tags: ["Pre-wire"], marker_id: "m1" });
    const back = toLocal("photos", { ...remote, created_at: ts, updated_at: ts, taken_at: ts }) as unknown as Photo;
    expect(back).toMatchObject({ kind: "video", videoId: "vid1", videoMime: "video/mp4", durationSec: 42.4, videoBytes: 12_345_678, imageId: "poster1", markerId: "m1", room: "Den" });
    // A still photo sends nulls (and an older row without the columns reads back as a photo).
    const still = toRemote("photos", photo() as unknown as Record<string, unknown>);
    expect(still).toMatchObject({ kind: null, video_id: null, duration_sec: null });
    expect(isVideo(toLocal("photos", { ...still, created_at: ts, updated_at: ts, taken_at: ts }) as unknown as Photo)).toBe(false);
  });

  it("counts a video waiting on its clip once, and says which clips are still uploading", () => {
    const queue = [
      { table: "images", rowId: "vid1" },
      { table: "images", rowId: "vid1" },
      { table: "images", rowId: "poster1" },
      { table: "photos", rowId: "ph1" },
    ];
    const ids = [clip, photo({ id: "ph2", imageId: "img2" })].map(mediaFileId);
    expect(pendingUploadCount(queue, ids)).toBe(1);
    expect([...pendingUploadIds(queue, ["vid1", "vid2"])]).toEqual(["vid1"]);
    expect(pendingUploadIds(queue, []).size).toBe(0);
  });
});

describe("videos in photo reports", () => {
  it("puts the photo id (never a storage path) and length in the snapshot", () => {
    expect(snapshotVideo(clip)).toEqual({ id: "ph1", durationSec: 42 });
    expect(snapshotVideo(photo())).toBeUndefined();
    expect(JSON.stringify(snapshotVideo(clip))).not.toContain("vid1");
  });
  it("reads a snapshot's video leniently and refuses anything that isn't a plain id", () => {
    expect(readSnapshotVideo({ id: "ph1", durationSec: 42 })).toEqual({ id: "ph1", durationSec: 42 });
    expect(readSnapshotVideo({ id: "ph1" })).toEqual({ id: "ph1", durationSec: 0 });
    for (const bad of [null, undefined, "ph1", { id: "../p2/x" }, { id: "p2/vid" }, { id: "" }, { id: 5 }]) expect(readSnapshotVideo(bad), JSON.stringify(bad)).toBeNull();
  });
  it("marks videos in English on the client page and the PDF", () => {
    expect(videoBadge(42)).toBe("▶ Video 0:42");
    expect(pdfVideoNote(125)).toBe("VIDEO 2:05 · still frame shown; the clip plays on the online photo report");
    // The PDF's built-in font has no ▶.
    expect(pdfVideoNote(5)).not.toContain("▶");
  });
});

describe("report link video route", () => {
  const SB = "https://sb.example.co";
  const TOKEN = "abcdefghijklmnopqrstuvwx";
  let rpcAnswer: unknown;
  let rpcCalls: unknown[];
  let signed: string[];
  let signStatus: number;

  beforeEach(() => {
    vi.resetModules();
    rpcAnswer = "p1/vid1";
    rpcCalls = [];
    signed = [];
    signStatus = 200;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SB);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(input instanceof Request ? input.url : input));
        if (u.pathname === "/rest/v1/rpc/photo_report_video_path") {
          rpcCalls.push(JSON.parse(String(init!.body)));
          return Response.json(rpcAnswer);
        }
        if (u.pathname.startsWith("/storage/v1/object/sign/plans/")) {
          signed.push(u.pathname.slice("/storage/v1/object/sign/plans/".length));
          return signStatus === 200 ? Response.json({ signedURL: `/object/sign/plans/${signed[signed.length - 1]}?token=sig` }) : new Response("{}", { status: signStatus });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const get = (q: string) => new Request(`http://localhost/api/photos/report-video?${q}`, { headers: { "cf-connecting-ip": "203.0.113.7" } });

  it("signs the path the database gives for a video of that report", async () => {
    const { GET } = await import("@/app/api/photos/report-video/route");
    const r = await GET(get(`t=${TOKEN}&id=ph1`));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ url: `${SB}/storage/v1/object/sign/plans/p1/vid1?token=sig` });
    expect(rpcCalls).toEqual([{ p_token: TOKEN, p_photo_id: "ph1" }]);
    expect(signed).toEqual(["p1/vid1"]);
  });

  it("answers not found for a video the report doesn't list (or a withdrawn / expired link)", async () => {
    rpcAnswer = null;
    const { GET } = await import("@/app/api/photos/report-video/route");
    expect((await GET(get(`t=${TOKEN}&id=ph9`))).status).toBe(404);
    expect(signed).toEqual([]);
  });

  it("never signs a malformed path, and checks the token and id before asking", async () => {
    rpcAnswer = "../p2/secret";
    const { GET } = await import("@/app/api/photos/report-video/route");
    expect((await GET(get(`t=${TOKEN}&id=ph1`))).status).toBe(404);
    expect((await GET(get(`t=short&id=ph1`))).status).toBe(404);
    expect((await GET(get(`t=${TOKEN}&id=..%2Fx`))).status).toBe(404);
    expect(signed).toEqual([]);
    expect(rpcCalls.length).toBe(1);
    expect(safeJobPath("p1/v")).toBe("p1/v");
    for (const bad of ["p1/v/x", "p1", "../v", "p1/../v", 3, null]) expect(safeJobPath(bad), String(bad)).toBeNull();
  });

  it("says when the clip hasn't finished uploading", async () => {
    signStatus = 400;
    const { GET } = await import("@/app/api/photos/report-video/route");
    const r = await GET(get(`t=${TOKEN}&id=ph1`));
    expect(r.status).toBe(404);
    expect((await r.json()).code).toBe("not_uploaded");
  });
});
