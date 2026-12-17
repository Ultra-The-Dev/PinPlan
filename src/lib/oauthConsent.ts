// Rules for the OAuth consent page (/oauth/consent, docs/mcp-connector.md) and the sign-in that leads back to it.
// Pure, so they're tested on their own (tests/oauthConsent.test.ts).

export const CONSENT_PATH = "/oauth/consent";
/** Where /login keeps the page to return to while a sign-in link or confirmation email is opened (localStorage: the
 *  emailed link opens in a new tab of the same browser). */
export const LOGIN_NEXT_KEY = "pinplan.loginNext";
/** How long a kept return path stays good. */
export const LOGIN_NEXT_MAX_AGE_MS = 15 * 60_000;

const BASE = "https://return-path.invalid";

/** Pages /login may go back to: the consent page, and a job opened from a link before signing in (/project?id=…). */
const RETURN_PATHS = [CONSENT_PATH, "/project"];

/**
 * The page to go back to after signing in, or null. Only a same-origin path that is exactly one of RETURN_PATHS with a
 * query counts. Anything else (another site, "//host", backslashes, other paths, encoded tricks that resolve
 * elsewhere) is refused, so /login?next=… can never send anyone off the site.
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length > 2000) return null;
  const path = RETURN_PATHS.find((p) => raw.startsWith(`${p}?`));
  if (!path) return null;
  if (raw.includes("\\") || raw.includes("//") || /[\u0000-\u001f\u007f\s]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (u.origin !== BASE || u.pathname !== path || !u.search) return null;
  return `${u.pathname}${u.search}`;
}

/** /login with the way back to the consent page. */
export function loginHref(returnPath: string): string {
  const safe = safeReturnPath(returnPath);
  return safe ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}

/** Hosts Northpin connects to: Claude's own (claude.ai, claude.com and their subdomains). */
const ALLOWED_HOSTS = ["claude.ai", "claude.com"];

/** Is this redirect URI one of Claude's, over https (no other port, no user info)? Only those may be approved. */
export function isClaudeRedirect(uri: string | null | undefined): boolean {
  if (typeof uri !== "string" || !uri) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** The host to show for a redirect URI ("claude.ai"), or the raw text when it isn't a URL. */
export function redirectHost(uri: string | null | undefined): string {
  try {
    return new URL(String(uri)).host;
  } catch {
    return String(uri ?? "");
  }
}

/** An authorization id as Supabase hands it over (a UUID or similar token); anything else isn't sent on. */
export const validAuthorizationId = (id: string | null | undefined): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(id);

/** The value kept under LOGIN_NEXT_KEY, or null when the path isn't one we'd follow. */
export function storedNext(path: string | null | undefined, now = Date.now()): string | null {
  const safe = safeReturnPath(path);
  return safe ? JSON.stringify({ path: safe, at: now }) : null;
}

/** The kept return path when it is still fresh (and still safe), else null. */
export function readStoredNext(raw: string | null | undefined, now = Date.now()): string | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof v.at !== "number" || now - v.at > LOGIN_NEXT_MAX_AGE_MS || v.at - now > 60_000) return null;
    return safeReturnPath(typeof v.path === "string" ? v.path : null);
  } catch {
    return null;
  }
}
