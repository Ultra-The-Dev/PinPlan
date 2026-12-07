// GET /api/photos/report-video?t=<report token>&id=<photo id> → { url } (a signed URL of the clip, valid one hour)
// The photo report link page (/r) plays a job video with this. The clip stays in the private plans bucket; the token is
// the only key, with the same rules as the report's photos: the link must be live (not withdrawn, not expired) and must
// list that video. The path is never taken from the report's snapshot (the app writes it): the database function
// photo_report_video_path (20261207001000_photo_videos.sql) reads it from the photo row of the report's own job.
// 404 for anything else (unknown token, withdrawn, expired, not in the report, deleted, not a video). 501 without a
// service key. Reads are limited per IP.
import { clientIpKey, rateLimiter } from "@/lib/server/email";
import { IMAGE_ID_RE, safeJobPath } from "@/lib/server/storagePath";
import { serviceConfigured, serviceFetch, supabaseUrl } from "@/lib/server/supabaseAdmin";

const HOUR = 60 * 60 * 1000;
const readsPerIp = rateLimiter(HOUR, 300);
const SIGN_SECONDS = 60 * 60;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const BUCKET = "plans";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });
const notFound = () => json({ error: "This video isn't available.", code: "not_found" }, 404);

export async function GET(req: Request) {
  if (!supabaseUrl() || !serviceConfigured()) return json({ error: "Videos need cloud sync, which isn't set up on this server.", code: "unavailable" }, 501);
  if (readsPerIp.limited(clientIpKey(req))) return json({ error: "Too many requests. Wait a few minutes and try again.", code: "rate_limited" }, 429);
  const q = new URL(req.url).searchParams;
  const token = q.get("t") ?? "";
  const id = q.get("id") ?? "";
  if (!TOKEN_RE.test(token) || !IMAGE_ID_RE.test(id)) return notFound();
  let path: string | null;
  try {
    const r = await serviceFetch("/rest/v1/rpc/photo_report_video_path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ p_token: token, p_photo_id: id }),
    });
    if (r.status === 404) return notFound(); // function missing: the migration hasn't been run
    if (!r.ok) return json({ error: "Couldn't load the video. Try again.", code: "upstream" }, 502);
    path = safeJobPath(await r.json());
  } catch {
    return json({ error: "Couldn't load the video. Try again.", code: "upstream" }, 502);
  }
  if (!path) return notFound();
  try {
    const r = await serviceFetch(`/storage/v1/object/sign/${BUCKET}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: SIGN_SECONDS }),
    });
    // Not uploaded yet (still on the phone that recorded it) or removed.
    if (r.status === 400 || r.status === 404) return json({ error: "This video hasn't finished uploading yet. Try again later.", code: "not_uploaded" }, 404);
    if (!r.ok) return json({ error: "Couldn't load the video. Try again.", code: "upstream" }, 502);
    const { signedURL } = (await r.json()) as { signedURL?: string };
    if (!signedURL) return json({ error: "Couldn't load the video. Try again.", code: "upstream" }, 502);
    return json({ url: signedURL.startsWith("http") ? signedURL : `${supabaseUrl()}/storage/v1${signedURL}` });
  } catch {
    return json({ error: "Couldn't load the video. Try again.", code: "upstream" }, 502);
  }
}
