# Claude connector (MCP)

People can add Northpin to Claude (claude.ai or Claude Desktop: **Settings › Connectors › Add custom connector**,
address `https://northpin.app/api/mcp`). After they sign in and approve, Claude can read their jobs, a job's takeoff
and priced estimate, and their quotes, and can create a **draft** quote for a job. That's all: it never issues,
numbers, sends or emails a document, never places or changes devices (counts come only from devices placed in the
app), and never touches payments.

Code: `src/lib/server/mcp/` (`http.ts` HTTP + auth + limits, `rpc.ts` JSON-RPC/MCP, `token.ts` token checks, `tools.ts`
the tools, `data.ts` database reads and the insert), routes `src/app/api/mcp/route.ts` and
`src/app/.well-known/oauth-*`, the consent page `src/app/oauth/consent/page.tsx` + `src/components/auth/OAuthConsent.tsx`
(rules in `src/lib/oauthConsent.ts`), Settings › Claude `src/components/integrations/OAuthGrantsPanel.tsx`.
Tests: `tests/mcp.test.ts` (with the fake Supabase in `tests/helpers/fakeSupabase.ts`), `tests/oauthConsent.test.ts`,
`e2e/oauthConsent.spec.ts`.

## How sign-in works

Northpin doesn't run its own OAuth server: it uses **Supabase Auth's OAuth 2.1 server**, so the tokens Claude holds
are ordinary Supabase user tokens for that person.

1. Claude calls `POST /api/mcp` without a token and gets `401` with
   `WWW-Authenticate: Bearer resource_metadata="https://northpin.app/.well-known/oauth-protected-resource/api/mcp"`.
2. That document (RFC 9728) names the authorization server: `<SUPABASE_URL>/auth/v1`. Claude reads Supabase's metadata
   at `<SUPABASE_URL>/.well-known/oauth-authorization-server/auth/v1`, registers itself (dynamic client registration)
   and sends the person to Supabase's authorize endpoint with PKCE.
3. Supabase sends the browser to **`https://northpin.app/oauth/consent?authorization_id=…`**. Signed out → `/login`
   with `?next=/oauth/consent?…` (only that path is ever followed back; kept in localStorage for 15 minutes too, so an
   emailed sign-in link opened in a new tab still returns there). The page shows the app's name, where it returns to, what it can do, the
   account and company, and **Approve / Deny**. Approve is offered only when the redirect goes to `claude.ai` or
   `claude.com` (or a subdomain) over https; anything else can only be denied. Technicians are told prices aren't
   available to them (they may still connect: jobs and counts only).
4. Supabase redirects back to Claude with a code; Claude swaps it for an access token (and refresh token) and calls
   `/api/mcp` with `Authorization: Bearer <token>`.

Every call checks the token locally (ES256 signature against the project's JWKS, cached 10 minutes; issuer
`<SUPABASE_URL>/auth/v1`; not expired; role `authenticated`; a user id; and a `client_id` claim, so an ordinary app
session token is refused). Before running tools it also asks Supabase (`/auth/v1/user`) whether the session still
stands, so removing the connection stops Claude at once instead of when the token expires (about an hour).

`/.well-known/oauth-authorization-server` on our host is a copy of Supabase's metadata (cached 5 minutes; 404 while
Supabase's OAuth server is off) for clients that look there.

## The endpoint

`POST /api/mcp`: MCP Streamable HTTP, **stateless** (no session ids, no event stream, nothing kept between requests;
fine on Cloudflare Workers). JSON-RPC 2.0, one message or a batch (≤ 20), answered with `application/json`;
notifications get `202`. Methods: `initialize` (protocol versions 2025-11-25, 2025-06-18, 2025-03-26; the client's
if supported, else the newest), `ping`, `tools/list`, `tools/call`; anything else `-32601`. `GET` / `PUT` / `DELETE`
answer `405` with `Allow: POST`. Body limit 256 KB (`413`). A browser `Origin` that is plain http and not our own (or localhost) is refused (`403`); https origins are fine (bearer tokens, no cookies).
An `MCP-Protocol-Version` header we don't speak gets `400`. Limits: 300 calls without a valid token / 5 min per address (in memory; signed-in calls aren't counted per
address, since every Claude user arrives from Anthropic's few addresses), 120 tool calls / 5 min and 3000 / day per person (shared store, `rate_limit_hit()`; in memory without the service key).

## Tools

| Tool | Input | What it does |
| --- | --- | --- |
| `list_jobs` | `search?`, `status?` (estimate/approved/installed), `limit?` ≤ 50 | Jobs newest first: id, client, address, status, updated, device count, app link |
| `get_job` | `job_id` | Job details and the takeoff per floor (`computeTakeoff`): devices by type (count pins count as their count), tentative, cable feet and home runs, LED feet, closets |
| `get_job_estimate` | `job_id` | The priced estimate (`projectEstimate`, as Money › Pricing shows it): lines, labor total, subtotal, tax, total, markup %, labor mode. Office only |
| `list_quotes` | `job_id?`, `status?`, `limit?` ≤ 50 | Quotes newest first with totals (`documentTotals`). Office only |
| `get_quote` | `quote_id` | One quote: sections, lines, taxes, deposit, totals. Office only |
| `create_draft_quote` | `job_id`, `request_id`, `title?`, `notes?`, `grouping?`, `detail?`, `lines?` (≤ 50 extra lines) | A draft quote built exactly like **New quote from job pricing** (`newDocument` + `quoteFromEstimate`, company invoicing settings, section subtotals), extra lines under "Additional items". Status draft, no number. Office only |

All inputs are JSON Schema with `additionalProperties: false`; bad arguments come back as a tool error the model can
read. Only `create_draft_quote` is not read-only (`destructiveHint: false`, `idempotentHint: true`).

`create_draft_quote` is idempotent: the document id is `mcp-` + the first 20 base64url characters of
SHA-256(`user id`, `job id`, `request_id`), and the row is inserted with `on_conflict=id` + `resolution=ignore-duplicates`,
so a retried call returns the draft it already made (never overwriting edits made since). A deleted draft isn't brought
back: use a new `request_id`. The row carries every column the apps' sync maps (`toRemote("salesDocs")`), so devices
pull it like any other document; it opens at `/project?id=<job>&tab=money&step=quote&doc=<id>` once the device has
synced. `grouping` and `detail` default to the company's invoicing settings (normally category, lines). `notes` go
above the company's standard quote notes; the internal note records that Claude drafted it.

### Where the numbers come from

Everything is read with the person's own token (anon key + `Authorization: Bearer <token>`), so row-level security
decides what they see and may write: their company's jobs, prices for the office only, the lapsed-company write lock.
**Never the service role** (that key is used only for the rate-limit counter). The estimate is put together as a
device that synced has it: the built-in device types with the company's own rows over them (by `my_billing_owner()`)
and prices from `device_type_prices` / `product_prices`; pricing = defaults ← `document_settings.preferences.pricing`
← `company_settings.preferences.takeoff` ← the job's `project_finance.pricing`; invoicing settings from
`document_settings.config`. Every list is paged (1000 rows a page). If the company never synced its pricing section,
the defaults apply, as on a fresh device.

Errors are plain tool errors: not found, technician ("Prices, estimates and quotes are handled by the office…"),
lapsed subscription ("…read-only…"), no access.

## Owner setup in Supabase (once)

1. **Authentication → OAuth Server**: enable it; **Authorization path** `/oauth/consent` (Site URL must be
   `https://northpin.app`); allow **dynamic client registration** (Claude registers itself).
2. Signing keys: the project must use asymmetric JWT signing keys (ES256; JWKS at `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`).
   HS256-only projects can't be used: the connector refuses tokens it can't verify locally.
3. Nothing else: no new environment variables, no migrations. Check: `GET https://northpin.app/.well-known/oauth-protected-resource/api/mcp`
   names `<SUPABASE_URL>/auth/v1`, and `GET <SUPABASE_URL>/.well-known/oauth-authorization-server/auth/v1` answers 200.

## Revoking access

- The person: **Settings › Claude** lists the apps with access (`supabase.auth.oauth.listGrants()`), with
  **Remove access** (`revokeGrant`), which ends that app's sessions and refresh tokens; the connector stops on its
  next call. Removing the connector in Claude only forgets it on Claude's side.
- The owner: a registered client can be removed for everyone from the Supabase dashboard's OAuth server settings.

## Security notes

- The access token is a full Supabase user token for that person. Against Supabase directly (PostgREST) it can do
  whatever the person could do in the app; the tool list is not the security boundary, row-level security is. Our own
  API routes refuse connector tokens (`isConnectorToken` in `src/lib/server/auth.ts`: `requireUser`,
  `requirePlatformAdmin`, account deletion), so a connector token can't send email, push to Billdu or accounting,
  take payments or delete the account through Northpin's server.
- Approving is limited to Claude's redirect hosts; the login return path is limited to `/oauth/consent?…` on our site.
- Tool output is data from the company's own jobs (client names and addresses included) and goes to the person's
  Claude account. Anthropic processes it under the person's own Claude agreement.
- `/oauth/` is kept out of search (robots.txt and `noindex`); `/api/` and `/.well-known/` aren't in the sitemap.
