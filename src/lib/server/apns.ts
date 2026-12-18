// Phone banners for the iPhone / iPad app through Apple's push service (server-only). Off until the APNs key is set:
// APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_P8 (an Apple Developer "Keys" key with Apple Push Notifications enabled; not the
// App Store Connect key). The text uses the app's own translations: `loc-key` / `title-loc-key` are English strings in
// ios/PinPlan/Localizable.xcstrings, so each phone shows the banner in its language.
import { serviceFetch } from "./supabaseAdmin";

const TOPIC_DEFAULT = "app.northpin.ios";

export interface PushAlert {
  titleKey: string;
  titleArgs?: string[];
  bodyKey: string;
  bodyArgs?: string[];
  /** Extra values for the app (which job to open). */
  data?: Record<string, string>;
  /** Same banner sent twice (a retry) shows once. */
  collapseId?: string;
}

interface Config {
  keyId: string;
  teamId: string;
  p8: string;
  topic: string;
}

function config(): Config | null {
  const keyId = process.env.APNS_KEY_ID?.trim();
  const teamId = process.env.APNS_TEAM_ID?.trim();
  const p8 = process.env.APNS_KEY_P8?.trim();
  if (!keyId || !teamId || !p8) return null;
  return { keyId, teamId, p8, topic: process.env.APNS_TOPIC?.trim() || TOPIC_DEFAULT };
}

export function pushConfigured(): boolean {
  return config() !== null;
}

const b64url = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

function pemBytes(p8: string): Uint8Array {
  const body = p8.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Apple wants the same token reused for up to an hour (and refuses new ones more often than every 20 minutes).
let cached: { jwt: string; at: number; keyId: string } | null = null;
const TOKEN_LIFE_MS = 45 * 60 * 1000;

/** The provider token (ES256 JWT) Apple checks on every request. */
export async function providerToken(c: Pick<Config, "keyId" | "teamId" | "p8">, now = Date.now()): Promise<string> {
  if (cached && cached.keyId === c.keyId && now - cached.at < TOKEN_LIFE_MS) return cached.jwt;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(c.p8) as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64urlText(JSON.stringify({ alg: "ES256", kid: c.keyId }));
  const claims = b64urlText(JSON.stringify({ iss: c.teamId, iat: Math.floor(now / 1000) }));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`)));
  const jwt = `${head}.${claims}.${b64url(sig)}`;
  cached = { jwt, at: now, keyId: c.keyId };
  return jwt;
}

export function __resetApnsForTests() {
  cached = null;
}

/** The JSON Apple delivers to the phone. */
export function pushPayload(a: PushAlert): Record<string, unknown> {
  return {
    aps: {
      alert: { "title-loc-key": a.titleKey, "title-loc-args": a.titleArgs ?? [], "loc-key": a.bodyKey, "loc-args": a.bodyArgs ?? [] },
      sound: "default",
    },
    ...(a.data ?? {}),
  };
}

interface Device {
  token: string;
  environment: string;
}

/**
 * Send one banner to every iPhone / iPad of these people. Never throws: a banner that doesn't go out is only logged.
 * Tokens Apple says are dead are removed. Returns how many were delivered.
 */
export async function pushToUsers(userIds: string[], alert: PushAlert): Promise<number> {
  const c = config();
  if (!c || !userIds.length) return 0;
  let devices: Device[] = [];
  try {
    const list = userIds.map((u) => `"${u.replace(/"/g, "")}"`).join(",");
    const r = await serviceFetch(`/rest/v1/push_devices?user_id=in.(${encodeURIComponent(list)})&select=token,environment`);
    if (!r.ok) return 0;
    devices = (await r.json()) as Device[];
  } catch {
    return 0;
  }
  if (!devices.length) return 0;
  let jwt: string;
  try {
    jwt = await providerToken(c);
  } catch (e) {
    console.error("[push] the APNs key couldn't be read:", (e as Error).message);
    return 0;
  }
  const body = JSON.stringify(pushPayload(alert));
  let sent = 0;
  await Promise.all(
    devices.map(async (d) => {
      const host = d.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
      try {
        const r = await fetch(`https://${host}/3/device/${d.token}`, {
          method: "POST",
          headers: {
            authorization: `bearer ${jwt}`,
            "apns-topic": c.topic,
            "apns-push-type": "alert",
            "apns-priority": "10",
            ...(alert.collapseId ? { "apns-collapse-id": alert.collapseId.slice(0, 64) } : {}),
            "content-type": "application/json",
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        if (r.ok) {
          sent++;
          return;
        }
        const reason = ((await r.json().catch(() => ({}))) as { reason?: string }).reason ?? "";
        if (r.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered" || reason === "DeviceTokenNotForTopic") {
          await serviceFetch(`/rest/v1/push_devices?token=eq.${encodeURIComponent(d.token)}`, { method: "DELETE" }).catch(() => undefined);
        } else {
          console.warn(`[push] APNs answered ${r.status} ${reason}`);
        }
      } catch (e) {
        console.warn("[push] APNs didn't answer:", (e as Error).message);
      }
    }),
  );
  return sent;
}
