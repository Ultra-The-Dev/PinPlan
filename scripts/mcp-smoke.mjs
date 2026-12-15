// End-to-end check of the Claude connector against production (docs/mcp-connector.md), run by
// .github/workflows/mcp-smoke.yml. Plays Claude's part with a throwaway account: registers an OAuth client the way
// Claude does, signs the account in, approves on its behalf (the same calls the consent page makes), exchanges the code
// with PKCE, then calls /api/mcp. Deletes the account and the client at the end. Prints no tokens or keys.
import crypto from "node:crypto";

const SB = process.env.SUPABASE_URL?.replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SITE = (process.env.SITE_URL || "https://northpin.app").replace(/\/$/, "");
if (!SB || !ANON || !SERVICE) throw new Error("SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.");
const AUTH = `${SB}/auth/v1`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const RESOURCE = `${SITE}/api/mcp`;

const b64url = (b) => Buffer.from(b).toString("base64url");
const say = (...a) => console.log(...a);
let ok = true;
const check = (name, cond, extra = "") => {
  say(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) ok = false;
  return cond;
};
async function j(res) {
  const t = await res.text();
  try { return JSON.parse(t); } catch { return { _text: t.slice(0, 300) }; }
}
const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };

let userId = null;
let clientId = null;
try {
  // 1. Throwaway account (confirmed, so no email goes out).
  const email = `mcp-smoke-${Date.now()}@example.com`;
  const password = b64url(crypto.randomBytes(24));
  let r = await fetch(`${AUTH}/admin/users`, { method: "POST", headers: admin, body: JSON.stringify({ email, password, email_confirm: true }) });
  const created = await j(r);
  userId = created.id ?? null;
  if (!check("create throwaway account", r.ok && !!userId, `HTTP ${r.status}`)) throw new Error("stop");

  // 2. Sign it in like the app does.
  r = await fetch(`${AUTH}/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  const session = await j(r);
  if (!check("password sign-in", r.ok && !!session.access_token, `HTTP ${r.status}`)) throw new Error("stop");
  const userAuth = { apikey: ANON, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" };

  // 3. Discovery the way Claude does it.
  r = await fetch(RESOURCE, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) });
  const challenge = r.headers.get("www-authenticate") ?? "";
  check("unauthenticated call gets 401 + resource_metadata", r.status === 401 && challenge.includes("resource_metadata="), `HTTP ${r.status}`);
  const prmUrl = challenge.match(/resource_metadata="([^"]+)"/)?.[1] ?? `${SITE}/.well-known/oauth-protected-resource/api/mcp`;
  const prm = await j(await fetch(prmUrl));
  check("protected resource metadata", prm.resource === RESOURCE && prm.authorization_servers?.[0] === AUTH, JSON.stringify(prm.authorization_servers));
  const asUrl = `${new URL(AUTH).origin}/.well-known/oauth-authorization-server${new URL(AUTH).pathname}`;
  const as = await j(await fetch(asUrl));
  check("authorization server metadata", !!as.registration_endpoint && !!as.token_endpoint, as.issuer ?? "");

  // 4. Register like Claude (dynamic client registration).
  r = await fetch(as.registration_endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude (smoke test)", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
  const reg = await j(r);
  clientId = reg.client_id ?? null;
  if (!check("client registration", r.ok && !!clientId, `HTTP ${r.status}`)) throw new Error("stop");

  // 5. Authorize with PKCE + resource (what Claude sends).
  const verifier = b64url(crypto.randomBytes(32));
  const chal = b64url(crypto.createHash("sha256").update(verifier).digest());
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: chal, code_challenge_method: "S256", state: "smoke", scope: "openid email profile offline_access", resource: RESOURCE });
  r = await fetch(`${as.authorization_endpoint}?${q}`, { redirect: "manual" });
  const loc = r.headers.get("location") ?? "";
  const consentUrl = loc ? new URL(loc, SITE) : null;
  const authId = consentUrl?.searchParams.get("authorization_id");
  if (!check("authorize redirects to the Northpin consent page", !!authId && consentUrl.origin === SITE && consentUrl.pathname === "/oauth/consent", `${r.status} ${consentUrl?.origin}${consentUrl?.pathname}`)) throw new Error("stop");
  r = await fetch(consentUrl.toString());
  check("consent page loads", r.ok, `HTTP ${r.status}`);

  // 6. The consent page's calls, as the signed-in person.
  r = await fetch(`${AUTH}/oauth/authorizations/${authId}`, { headers: userAuth });
  const details = await j(r);
  check("consent details", r.ok && (details.client?.name || details.redirect_url), `HTTP ${r.status} ${details.client?.name ?? ""}`);
  r = await fetch(`${AUTH}/oauth/authorizations/${authId}/consent`, { method: "POST", headers: userAuth, body: JSON.stringify({ action: "approve" }) });
  const approved = await j(r);
  const back = approved.redirect_url ? new URL(approved.redirect_url) : null;
  const code = back?.searchParams.get("code");
  if (!check("approve returns a code for Claude", r.ok && !!code && back.origin === "https://claude.ai", `HTTP ${r.status} ${back?.origin ?? JSON.stringify(approved).slice(0, 200)}`)) throw new Error("stop");

  // 7. Token exchange (public client, PKCE).
  r = await fetch(as.token_endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: RESOURCE }) });
  const tok = await j(r);
  if (!check("token exchange", r.ok && !!tok.access_token, `HTTP ${r.status} ${tok.error ?? ""} ${tok.error_description ?? ""}`)) throw new Error("stop");
  const claims = JSON.parse(Buffer.from(tok.access_token.split(".")[1], "base64url").toString());
  const head = JSON.parse(Buffer.from(tok.access_token.split(".")[0], "base64url").toString());
  say(`      token: alg=${head.alg} aud=${JSON.stringify(claims.aud)} role=${claims.role} client_id=${claims.client_id ? "yes" : "NO"} session_id=${claims.session_id ? "yes" : "no"} refresh=${tok.refresh_token ? "yes" : "no"}`);
  check("token carries client_id and role authenticated", !!claims.client_id && claims.role === "authenticated");

  // 8. The connector, as Claude.
  const mcp = async (id, method, params) => {
    const res = await fetch(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
    return { status: res.status, body: await j(res), auth: res.headers.get("www-authenticate") };
  };
  let m = await mcp(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
  check("initialize", m.status === 200 && !!m.body.result?.serverInfo, `HTTP ${m.status} ${m.auth ?? ""} ${JSON.stringify(m.body).slice(0, 200)}`);
  m = await mcp(2, "tools/list", {});
  const names = (m.body.result?.tools ?? []).map((t) => t.name);
  check("tools/list", m.status === 200 && names.length > 0, names.join(", "));
  for (const [i, name, args] of [[3, "list_jobs", {}], [4, "list_device_types", { search: "camera" }]]) {
    m = await mcp(i, "tools/call", { name, arguments: args });
    const text = m.body.result?.content?.find?.((c) => c.type === "text")?.text ?? JSON.stringify(m.body).slice(0, 200);
    check(`tools/call ${name}`, m.status === 200 && m.body.result && !m.body.result.isError, `${text.slice(0, 160).replace(/\s+/g, " ")}`);
  }
  // A token Claude would refresh with.
  if (tok.refresh_token) {
    r = await fetch(as.token_endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: clientId, resource: RESOURCE }) });
    const rt = await j(r);
    check("refresh token works", r.ok && !!rt.access_token, `HTTP ${r.status} ${rt.error ?? ""} ${rt.error_description ?? ""}`);
  }
} catch (e) {
  if (e.message !== "stop") { ok = false; say(`FAIL  unexpected: ${e.message}`); }
} finally {
  if (clientId) {
    const r = await fetch(`${AUTH}/admin/oauth/clients/${clientId}`, { method: "DELETE", headers: admin });
    say(`      cleanup client: HTTP ${r.status}`);
  }
  if (userId) {
    const r = await fetch(`${AUTH}/admin/users/${userId}`, { method: "DELETE", headers: admin });
    say(`      cleanup account: HTTP ${r.status}`);
  }
}
say(ok ? "ALL PASSED" : "SOME CHECKS FAILED");
process.exit(ok ? 0 : 1);
