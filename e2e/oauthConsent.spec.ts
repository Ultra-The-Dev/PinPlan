// The Claude connector's consent page (docs/mcp-connector.md), signed out: it sends the person to sign in with a safe
// way back (only /oauth/consent on this site), and the sign-in page never follows a `next` that leaves it.
// Local-only build (no Supabase), so /login shows "Accounts aren't available here".
import { expect, test } from "@playwright/test";

test("consent page without sign-in goes to /login with a safe return path", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/oauth/consent?authorization_id=3f1c2a9e-1b2c-4d5e-8f90-123456789abc");
  await page.waitForURL(/\/login\?/);
  const url = new URL(page.url());
  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("next")).toBe("/oauth/consent?authorization_id=3f1c2a9e-1b2c-4d5e-8f90-123456789abc");
  const robots = await page.request.get("/oauth/consent?authorization_id=x");
  expect(await robots.text()).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  expect(errors).toEqual([]);
});

test("discovery and the MCP endpoint answer without accounts set up", async ({ request }) => {
  const prm = await request.get("/.well-known/oauth-protected-resource/api/mcp");
  expect(prm.status()).toBe(404); // no Supabase on this build
  const get = await request.get("/api/mcp");
  expect(get.status()).toBe(405);
  expect(get.headers()["allow"]).toBe("POST");
  const post = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "initialize" } });
  expect(post.status()).toBe(503);
});
