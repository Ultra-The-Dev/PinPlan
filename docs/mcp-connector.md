# Claude connector (MCP)

People can add Northpin to Claude (claude.ai or Claude Desktop: **Settings › Connectors › Add custom connector**,
address `https://northpin.app/api/mcp`). After they sign in and approve, Claude can read their jobs, floors (plan
images), the catalog, a job's takeoff and priced estimate, and their quotes; it can **add pins** to a floor plan and
**update** existing pins as the person walks the job and describes it, choose the job's product per device type, and
create a **draft** quote (with optional alternative products). That's all: it never deletes devices, never issues,
numbers, sends or emails a document, and never touches payments. Counts still come only from pins on the plans.

Code: `src/lib/server/mcp/` (`http.ts` HTTP + auth + limits, `rpc.ts` JSON-RPC/MCP, `token.ts` token checks, `tools.ts`
the job / estimate / quote tools, `pins.ts` the plan tools, `context.ts` what they share, `data.ts` database reads and
writes), routes `src/app/api/mcp/route.ts` and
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

| `list_floors` | `job_id` | The job's floors (live plan sheets) in the app's order: id, name, floor number, page, sheet number, size in px, scale set or not, device count |
| `list_device_types` | `category?`, `search?` | The catalog as the app has it (built-in types, the company's rows over them, built-in additions): id, name, letter code (`symbol`), label prefix, category, kind (`led` = drawn as runs, not pins), unit, default mount (`outdoor` = exterior), default cable, and the type's products (brand, model, SKU). Prices for the office only |
| `get_floor_plan` | `job_id`, `floor` | A text block (JSON: the floor, the pins on it with id, code, type, x, y, room, label, count, tentative, product) and an MCP `image` block of the plan |
| `add_pins` | `job_id`, `floor`, `request_id`, `pins` (1–100: `type`, `x?`, `y?`, `room?`, `label?`, `notes?`, `count?`, `tentative?`, `product?`, `mount?`) | Inserts new pins only. Idempotent per `request_id` |
| `update_pins` | `job_id`, `updates` (1–100: `pin_id` + any of `x`, `y`, `room`, `label`, `notes`, `count`, `tentative`, `product` (null = the job's), `type`, `mount`) | Changes only the given fields of pins on that job. Never deletes |
| `set_job_product` | `job_id`, `type`, `product` (null clears) | The job's product for a device type (`Project.productChoices`, as Money › Pricing › Products for this job). Office only |

`create_draft_quote` also takes `alternatives` (≤ 20: `type`, `product`, `note?`), see "Offering the client options".

All inputs are JSON Schema with `additionalProperties: false`; bad arguments come back as a tool error the model can
read. Not read-only: `create_draft_quote` and `add_pins` (`destructiveHint: false`, `idempotentHint: true`),
`update_pins` and `set_job_product` (`destructiveHint: true`: they change existing values; `idempotentHint: true`). No
tool accepts a `deleted` field.

## Walking a job with Claude

The person walks the site and talks; Claude keeps the plan up to date:

1. `list_jobs` → `list_floors` (usually Attic, 2nd floor, 1st floor, Basement, Outdoor).
2. `get_floor_plan` for the floor they're on: Claude sees the plan image and the pins already there.
3. `add_pins` with the type ("C", "W", "outdoor camera", "outdoor speaker", "landscape light"…), the room, and x/y read
   off the image, or without x/y: then the pins go in a staging row along the top edge and the person drags them into
   place in the app.
4. `update_pins` to move a pin, fix its room or label, make it a count pin, mark it optional, or give it its own product.
5. `set_job_product` to pick the product for a type across the job (e.g. which access point every W pin gets).
6. `get_job_estimate` to read the price, then `create_draft_quote` (with `alternatives` to show cheaper or different
   products as options) for the office to review and send.

LED lighting (strips, stair lights) is drawn as **runs** in the app, not pins: the tools refuse LED types as pins and
say so. Drawing runs from Claude isn't built.

### Rules the plan tools follow

- **Types** resolve in stages, each of which must be unambiguous: exact id → letter code (`symbol`, case-insensitive)
  → label prefix (`abbrev`) → whole name → all words of the name ("cameras" matches "camera", "wifi" matches "Wi-Fi").
  Several matches at a stage is an error listing the candidates ("camera" → Indoor camera, Outdoor camera). Archived
  types are left out. **Products** resolve the same way among the type's products (id → brand + model → model or SKU →
  words); archived products only by id. **Floors**: id → name (any case) → sheet number → floor words ("1st floor",
  "first floor", "Floor 1", "Level 1" are the same; "outside", "exterior", "outdoors" mean "Outdoor") → sheet title.
- **New pins** are built like the editor's `addMarkers` (`src/lib/store.ts`): the type's default mount and cable, the
  job's default home-run closet (equipment closet on that floor first), no photo, no install record; written with
  `toRemote("markers")` so every synced column is set and devices pull them like any other pin. Labels number on
  like the app's (`nextLabel`: `<prefix>-<floor number>-<nn>`, e.g. `CAM-1-05`, counting every live pin of the job and
  the pins earlier in the same call) unless a label is given. `count` 2–9999 makes a count pin (1 = a normal pin).
- **Staging row** (no x/y): spots along the top edge, x from 0.04 to 0.94 every 0.06 of the width (about a symbol
  and a half apart when a phone fits the sheet), rows 0.08 of the width apart in pixels (as a fraction of the height),
  skipping spots within ~60 % of a step of any pin already on that floor; further rows below. Rooms are not used to place pins: nothing server-readable stores
  where a room is on a plan (room names live only on pins).
- **Idempotent**: a pin's id is `mcp-` + 20 base64url characters of SHA-256(user, job, `request_id`, its index), and
  the insert is `on_conflict=id` + ignore-duplicates, so a retry returns the pins already made (deleted ones stay
  deleted) and never overwrites. Reusing a `request_id` for different pins (another floor or type) is refused.
- **Updates** check every entry before writing anything; then each pin gets one PATCH of just the changed columns plus
  `updated_at` = max(now, stored + 1 ms) (the app's `editStamp`), filtered by id and job. The returned row is compared
  with what was sent: if the database's stale-write guard kept a newer copy, the pin is reported under `not_changed`.
  Same values → nothing written. A type change clears the pin's own product (as the device card does). An attached
  home-run line follows a moved device (points, estimated length, tentative), as `updateMarker` does.
- **Who may**: everyone on the job may add and update pins (RLS `is_project_member`, as in the app). A technician
  can't change a device the office **verified** (the tool refuses; the database's `install_verify_guard` protects the
  install record itself). `set_job_product` is office only, like Money › Pricing. A lapsed company is read-only.

### Plan images

`get_floor_plan` reads `<project>/<imageId>` (or `sheets.image_path` when it ends in `/<imageId>`: after a revision
it can still name the old drawing, and `sync.ts` trusts it the same way) from the private `plans` bucket at
`/storage/v1/object/authenticated/plans/…` with the person's token (storage RLS: job members). There is no smaller
stored rendition (thumbnails are made on each device and never uploaded), so the stored image is sent as is when it is
at most 4 MB (JPEG/PNG sniffed from its bytes); larger, or not uploaded yet, the text says so and no image is sent.

### Offering the client options

Two things in Northpin already show a client choices: **tentative pins** ("?"), which the estimate prices as
optional lines and a quote lists without counting; and **optional quote lines** (`DocLine.optional`, listed for the
client, not in the total). `create_draft_quote`'s `alternatives` uses the second: for each `{type, product}` it adds an
optional line under an **Options** heading, "Option: eero 6 — Wi-Fi access point", for the same quantity of that type
as the plans (count pins counted; tentative ones included), priced the way `buildEstimate` prices a product (material ×
(1 + markup), plus labor when labor is combined; a separate optional labor line when it isn't), with "In place of
<the job's product> …" underneath. The quote's total is unchanged. No new data model: the job still has one product
per type (`set_job_product`) and one per pin (`update_pins` → `product`).

### Catalog

The built-in catalog has indoor camera (`C`), outdoor camera (`OC`), Wi-Fi access point (`W`) and now **Outdoor
speaker** (`OSP`, prefix `OSPK`, audio, exterior, 16/4 speaker) and **Landscape light** (`LL`, prefix `LND`, lighting,
exterior, LV per manufacturer), appended to `SEED` in `src/lib/catalog.ts` (`OUTDOOR_SEED_IDS`) so older catalogs get
them through `builtInAdditions` like the alarm items. Their names are wrapped in `msg()` with translations in every
language's `lib-strings.ts`, but the app shows device type names as stored today (no built-in name is passed through
`t()`), so the translations aren't visible yet. The iPad app's catalog (`PinPlanCore/Catalog.swift`) doesn't have the two
new types yet.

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
lapsed subscription ("…read-only…"), no access. Writes (draft quotes, pins, the job's products) go through PostgREST
as the person too, so the same RLS, triggers and lapsed-company lock apply as in the app.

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
