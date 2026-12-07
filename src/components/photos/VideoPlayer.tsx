"use client";
// A job video in the photo viewer: the clip from this device when it is here (recorded here, works offline), else a
// short-lived signed URL from the cloud. A clip that isn't in the cloud yet (still uploading from the phone that
// recorded it) or can't be reached offline shows its poster with a note instead.
import { useEffect, useState } from "react";
import { db } from "@/lib/db";
import { getSupabase, PLANS_BUCKET } from "@/lib/supabase";
import { useSyncStatus } from "@/lib/sync";
import type { Photo } from "@/lib/types";
import { useBlobUrl } from "@/lib/useImage";
import { videoPath } from "@/lib/video";
import { useT } from "@/lib/i18n";

type Source = { id: string; url: string; local: boolean } | { id: string; problem: "offline" | "not_uploaded" | "no_cloud" };

/** Where a video's clip can be played from (null while looking). */
export function useVideoSource(photo: Photo): Source | null {
  const online = useSyncStatus((s) => s.online);
  const signedIn = useSyncStatus((s) => s.signedIn);
  const [src, setSrc] = useState<Source | null>(null);
  const id = photo.videoId ?? "";
  const path = videoPath(photo);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let objectUrl = "";
    void (async () => {
      const rec = await db().images.get(id).catch(() => undefined);
      if (cancelled) return;
      if (rec) {
        objectUrl = URL.createObjectURL(rec.blob);
        return setSrc({ id, url: objectUrl, local: true });
      }
      const sb = getSupabase();
      if (!sb || !signedIn || !path) return setSrc({ id, problem: "no_cloud" });
      if (!online) return setSrc({ id, problem: "offline" });
      try {
        const { data, error } = await sb.storage.from(PLANS_BUCKET).createSignedUrl(path, 60 * 60);
        if (cancelled) return;
        setSrc(error || !data?.signedUrl ? { id, problem: "not_uploaded" } : { id, url: data.signedUrl, local: false });
      } catch {
        if (!cancelled) setSrc({ id, problem: "offline" });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, path, online, signedIn]);
  return src && src.id === id ? src : null;
}

export default function VideoPlayer({ photo, className = "" }: { photo: Photo; className?: string }) {
  const t = useT();
  const poster = useBlobUrl(photo.imageId);
  const src = useVideoSource(photo);
  const [failed, setFailed] = useState<string | null>(null);
  const ratio = `${photo.width || 16} / ${photo.height || 9}`;
  if (src && "url" in src && failed !== src.url)
    return (
      <div className={`relative ${className}`} style={{ aspectRatio: ratio }}>
        <video
          key={src.url}
          src={src.url}
          poster={poster ?? undefined}
          controls
          playsInline
          preload="metadata"
          className="h-full w-full bg-black object-contain"
          data-testid="photo-video"
          aria-label={photo.caption || t("Job video")}
          onError={() => setFailed(src.url)}
        />
      </div>
    );
  const note = !src
    ? null
    : "url" in src
      ? t("This video can't be played in this browser. Use Save to download it.")
      : src.problem === "offline"
        ? t("You're offline. Videos recorded on another device play when you're back online.")
        : src.problem === "not_uploaded"
          ? t("This video is still uploading from the device that recorded it. Try again later.")
          : t("This video is on the device that recorded it. Sign in to cloud sync to play it here.");
  return (
    <div className={`relative ${className}`} style={{ aspectRatio: ratio }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {poster ? <img src={poster} alt={photo.caption ?? t("Job video")} className="h-full w-full object-contain opacity-60" /> : <div className="h-full w-full animate-pulse bg-white/5" />}
      {note && (
        <p className="absolute inset-x-4 top-1/2 -translate-y-1/2 rounded-lg bg-black/70 px-4 py-3 text-center text-sm text-white" role="status" data-testid="video-note">
          {note}
        </p>
      )}
    </div>
  );
}
