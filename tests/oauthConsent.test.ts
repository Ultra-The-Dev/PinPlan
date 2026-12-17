// The consent page's rules (src/lib/oauthConsent.ts): only Claude's redirect hosts can be approved, and the sign-in
// page only ever returns to the consent page on this site. Plus: connector tokens can't be used on the app's own routes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isClaudeRedirect, loginHref, readStoredNext, redirectHost, safeReturnPath, storedNext, validAuthorizationId } from "@/lib/oauthConsent";
import { isConnectorToken, requireUser } from "@/lib/server/auth";

describe("redirect host allowlist", () => {
  it("allows Claude's hosts over https", () => {
    for (const u of ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/x", "https://www.claude.ai/cb", "https://a.b.claude.com/cb?x=1", "https://claude.ai:443/cb", "https://CLAUDE.AI/cb"])
      expect(isClaudeRedirect(u), u).toBe(true);
  });
  it("refuses everything else", () => {
    for (const u of [
      "http://claude.ai/cb",
      "https://claude.ai.evil.com/cb",
      "https://evilclaude.ai/cb",
      "https://notclaude.com/cb",
      "https://claude.ai@evil.com/cb",
      "https://user:pw@claude.ai/cb",
      "https://claude.ai:8443/cb",
      "javascript:alert(1)",
      "claude.ai/cb",
      "",
      null,
      undefined,
    ])
      expect(isClaudeRedirect(u as string), String(u)).toBe(false);
  });
  it("shows the host", () => {
    expect(redirectHost("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
  });
});

describe("login return path", () => {
  it("keeps only the consent page on this site", () => {
    expect(safeReturnPath("/oauth/consent?authorization_id=abc-123")).toBe("/oauth/consent?authorization_id=abc-123");
    for (const p of [
      "https://evil.com/oauth/consent?x=1",
      "//evil.com/oauth/consent?x=1",
      "/\\evil.com/oauth/consent?x=1",
      "/oauth/consent",
      "/oauth/consent/../../jobs?x=1",
      "/oauth/consentx?x=1",
      "/jobs",
      "/oauth/consent?next=//evil.com",
      "/oauth/consent?x=1\nLocation: evil",
      "javascript:alert(1)",
      "",
      null,
    ])
      expect(safeReturnPath(p as string), String(p)).toBeNull();
    expect(loginHref("/oauth/consent?authorization_id=a1b2c3d4")).toBe("/login?next=%2Foauth%2Fconsent%3Fauthorization_id%3Da1b2c3d4");
    expect(loginHref("https://evil.com")).toBe("/login");
  });
  it("also returns to a job opened from a link before signing in", () => {
    expect(safeReturnPath("/project?id=QWg_YvQS_hTk&tab=money&step=quote")).toBe("/project?id=QWg_YvQS_hTk&tab=money&step=quote");
    for (const p of ["/project", "/projectx?id=1", "//evil.com/project?id=1", "/project/../jobs?x=1", "https://evil.com/project?id=1"])
      expect(safeReturnPath(p), p).toBeNull();
  });
  it("keeps the return path for 15 minutes, still checked when read back", () => {
    const p = "/oauth/consent?authorization_id=a1b2c3d4";
    const kept = storedNext(p, 1_000_000)!;
    expect(readStoredNext(kept, 1_000_000 + 60_000)).toBe(p);
    expect(readStoredNext(kept, 1_000_000 + 16 * 60_000)).toBeNull();
    expect(storedNext("https://evil.com/x")).toBeNull();
    expect(readStoredNext(JSON.stringify({ path: "//evil.com/oauth/consent?x=1", at: 1_000_000 }), 1_000_000)).toBeNull();
    expect(readStoredNext("not json")).toBeNull();
  });
  it("checks authorization ids", () => {
    expect(validAuthorizationId("3f1c2a9e-1b2c-4d5e-8f90-123456789abc")).toBe(true);
    expect(validAuthorizationId("../x")).toBe(false);
    expect(validAuthorizationId(null)).toBe(false);
  });
});

describe("connector tokens on the app's own routes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const jwt = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  it("are refused before Supabase is even asked", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    const f = vi.fn(async () => Response.json({ id: "user-1" }));
    vi.stubGlobal("fetch", f);
    const oauth = jwt({ sub: "u", client_id: "claude" });
    expect(isConnectorToken(oauth)).toBe(true);
    const r = await requireUser(new Request("https://x.test/api/billdu/send", { headers: { authorization: `Bearer ${oauth}` } }));
    expect(r.ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
    const app = jwt({ sub: "u" });
    expect(isConnectorToken(app)).toBe(false);
    expect((await requireUser(new Request("https://x.test/api/x", { headers: { authorization: `Bearer ${app}` } }))).ok).toBe(true);
  });
});
