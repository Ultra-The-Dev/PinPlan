# Claude connector (MCP)

People can add Northpin to Claude (claude.ai or Claude Desktop: **Settings › Connectors › Add custom connector**,
address `https://northpin.app/api/mcp`). After they sign in and approve, Claude can read nearly everything a contractor
asks about a job: one search across the company, the job's client contact, status and health, floors (plan images),
every device with its details, wiring and home runs, install progress, tasks, photos (and look at one), checklists,
daily logs, forms, RFIs, the schedule look-ahead, job files (names only), the catalog and, for the office, the priced
estimate, quotes, invoices, change orders, a job's billing and the price list. It can **add pins**, **update**
and **delete** pins as the person walks the job, choose the job's product per device type, **add tasks**, **add a note**
to the daily log (a new entry), **set a job's status** (office), change the job's **Pricing step** (office: line
prices, quantities and text, optional lines in or out, remove or reset any line, add charges), and create, **edit** and
**delete** a **draft** quote (office). What it can delete: pins, draft quotes and lines on a draft quote (and lines on
a job's pricing, which reset brings back). It never issues, numbers, sends or emails a document, never changes or
deletes a finalized, sent or answered one, and never touches payments, jobs or photos. Counts still come only from
pins on the plans. The deleting and editing tools take `preview: true` (exactly what would change, before and after,
nothing saved), and their descriptions and the server instructions tell Claude to show the person the preview and
get their OK before applying: the owner asked to confirm every change.

Code: `src/lib/server/mcp/` (`http.ts` HTTP + auth + limits, `rpc.ts` JSON-RPC/MCP, `token.ts` token checks, `tools.ts`
the job / estimate / quote tools, `pins.ts` the plan tools, `jobTools.ts` search, job details, pins, wiring, install
progress and the job's status, `fieldTools.ts` tasks, photos, checklists, logs, forms, RFIs, schedule and files,
`moneyTools.ts` invoices, documents, billing, change orders, the price list and the company, `editTools.ts` editing
and deleting draft quotes and the job's Pricing step, `quotes.ts` quote / estimate answers shared by both,
`confirm.ts` the preview wording, `format.ts` links and
paging, `context.ts` what they share, `data.ts` database reads and writes), routes `src/app/api/mcp/route.ts` and
`src/app/.well-known/oauth-*`, the consent page `src/app/oauth/consent/page.tsx` + `src/components/auth/OAuthConsent.tsx`
(rules in `src/lib/oauthConsent.ts`), Settings › Claude `src/components/integrations/OAuthGrantsPanel.tsx`.
Tests: `tests/mcp.test.ts`, `tests/mcpDetails.test.ts` and `tests/mcpEdits.test.ts` (with the fake Supabase in `tests/helpers/fakeSupabase.ts`, which
understands the PostgREST operators the tools send: eq, neq, in, not.in, ilike, gt/gte/lt/lte, is, or=(…), order and
`Prefer: count=exact`), `tests/oauthConsent.test.ts`,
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
| `get_quote` | `quote_id` | One quote: sections, lines (each with its `line_id`, headings too), taxes, deposit, totals. Office only |
| `create_draft_quote` | `job_id`, `request_id`, `title?`, `notes?`, `grouping?`, `detail?`, `lines?` (≤ 50 extra lines) | A draft quote built exactly like **New quote from job pricing** (`newDocument` + `quoteFromEstimate`, company invoicing settings, section subtotals), extra lines under "Additional items". Status draft, no number. Office only |

| `list_floors` | `job_id` | The job's floors (live plan sheets) in the app's order: id, name, floor number, page, sheet number, size in px, scale set or not, device count |
| `list_device_types` | `category?`, `search?` | The catalog as the app has it (built-in types, the company's rows over them, built-in additions): id, name, letter code (`symbol`), label prefix, category, kind (`led` = drawn as runs, not pins), unit, default mount (`outdoor` = exterior), default cable, and the type's products (brand, model, SKU). Prices for the office only |
| `get_floor_plan` | `job_id`, `floor` | A text block (JSON: the floor, the pins on it with id, code, type, x, y, room, label, count, tentative, product) and an MCP `image` block of the plan |
| `add_pins` | `job_id`, `floor`, `request_id`, `pins` (1–100: `type`, `x?`, `y?`, `room?`, `label?`, `notes?`, `count?`, `tentative?`, `product?`, `mount?`, `closet?`) | Inserts new pins only. Idempotent per `request_id`. Without `closet`, the home-run closet follows the job's pins (same type, then same category, then the job's main closet; `src/lib/closetDefault.ts`), as in the editors |
| `update_pins` | `job_id`, `updates` (1–100: `pin_id` + any of `x`, `y`, `room`, `label`, `notes`, `count`, `tentative`, `product` (null = the job's), `type`, `mount`, `closet` (id or name; null = none), `loop_from` (LED loop: a pin id or label on the same floor; null ends it)) | Changes only the given fields of pins on that job; a closet change moves the pin's home-run line to it (no closet: the line goes, as in the app). A looped spot loses its own cable and home run (one cable per zone) and the plans draw a line from its source; ending the loop gives back the type's default cables. Circles and other floors are refused. `list_pins` shows `loop_from` (id and label). Never deletes (`delete_pins` does) |
| `delete_pins` | `job_id`, `pin_ids` (1–100), `reason?` (echoed, not stored), `preview?` | Soft delete exactly like the editor's `deleteMarkers`: each pin gets `deleted: true` with the app's edit stamp (`editStampAfter`, checked after: a newer copy the database kept is reported in `not_deleted`), and every live run with that `marker_id` (any kind; home runs) is soft-deleted too. Nothing else (tasks, photos) is touched, as in the app. All pins are checked first: a pin of another job refuses the call, and a technician can't delete a device the office verified (the `canSetInstall` rule update_pins uses). Already-deleted pins are listed, not refused. The app has no undo for it (the editor's undo is its own in-memory history), so the answer lists each deleted pin's type, floor, x/y and room to add it again with `add_pins` |
| `set_job_product` | `job_id`, `type`, `product` (null clears) | The job's product for a device type (`Project.productChoices`, as Money › Pricing › Products for this job). Office only |

`create_draft_quote` also takes `alternatives` (≤ 20: `type`, `product`, `note?`), see "Offering the client options".

Editing tools (round 3, office only; RLS keeps `sales_documents` and `estimate_lines` to the office anyway). Each takes
`preview?`: with `preview: true` it works out and returns exactly what would change and writes nothing.

| Tool | Input | What it does |
| --- | --- | --- |
| `update_draft_quote` | `quote_id`, `request_id?` (required with adds), `title?`, `notes?` (replaces), `discount?` (`{type: pct\|fixed, value}`, value 0 removes; null fields mean not given), `changes?` (≤ 100: `{op: "update", line_id, description?, details?, qty?, unit_price?, unit?, taxable?, optional?}`, `{op: "delete", line_id}`, `{op: "add", description, qty, unit_price, unit?, details?, taxable?, optional?, section?}`, `{op: "move", line_id, section}`), `preview?` | Quotes only (`kind = quote`), status `draft`, no number, and no client link / sent / viewed / answered (`wasSent`); anything else is refused with "make a new draft or a change order". Changes apply in order, all or nothing (`applyQuoteEdit`). Headings are lines with `kind: "section"`: a heading's text can change; deleting one keeps its lines (they join the section above, as the editor's "Delete heading"). `add` goes at the end of `section` (heading text or line_id; a new heading at the end if none matches; default "Additional items"); `move` to the end of a section, `""` = above the first heading. Totals: `withTotals` (`documentTotals`). Writes one PATCH of `title, notes, discount, lines, subtotal, discount_total, tax_total, total, amount_paid, balance_due, updated_at` (from `toRemote("salesDocs")`; never status, number, links or answers) filtered on `id, kind=quote, status=draft, deleted=false, number is null, updated_at=<the raw stored value>`: no row back means it changed meanwhile, so it reads again and re-applies once, then answers "changed in the app meanwhile". Added lines get ids from `request_id` (`stableId`), so a retry finds them and changes nothing; deleting a line already gone is listed in `already_gone`. Answers the quote with lines, totals and link |
| `delete_draft_quote` | `quote_id`, `preview?` | As the editor's `deleteDraft`: soft delete (`deleted: true` + edit stamp) of a draft quote only (same rules as above; issued ones are voided in the app). Already deleted: says so |
| `set_estimate_prices` | `job_id`, `request_id?` (required with `add`), `lines?` (≤ 100: `key` + `unit_price?`, `qty?`, `description?`, `unit?`, `included?` (optional lines only), `reset?` or `remove?` (each alone)), `add?` (`description`, `qty`, `unit_price`, `unit?`), `remove?` (keys), `preview?` | Money › Pricing exactly as the app writes it (`store.ts` `upsertEstimateLine` / `removeEstimateOverride`): one `estimate_lines` row per key, id `<job id>:<key>` (`estimateLineId`) or the newest live override's id, full-row upsert (`toRemote("estimateLines")`, `on_conflict=id`, merge) stamped after every stored copy of that id (a soft-deleted one after a reset comes back). `remove` (or a line's `remove: true`) works on any line, takeoff or added: `removed: true`, which `buildEstimate` leaves out; `reset` soft-deletes every live row for the key (takeoff lines only). Added charges are `custom:mcp-…` keys from `request_id`, `sort` = now in ms. Keys must be the takeoff's (`projectEstimate` with no overrides) or a live added line. Rows the stale-write guard kept newer are listed in `not_changed`. Answers like `get_job_estimate`, worked out again; a preview answers `changed_lines` (before / after) and the estimate after. Never touches pins, counts or quotes |

Detail tools (round 2). "Job or all" means `job_id?`: one job, or every job the person can see (deleted jobs left
out). Lists take `limit?` / `offset?` and answer `total` and, when there is more, `next_offset`.

| Tool | Input | What it returns |
| --- | --- | --- |
| `search` | `query`, `types?` (jobs, tasks, rfis, quotes, invoices, change_orders), `limit?` ≤ 25 per type | Typed hits with id, job id, title, detail, status, link and a total per type. Jobs: client, address, email, phone, labels (matched in memory over the live jobs). Tasks: title / description / room, or `#12`. RFIs: subject / question / answer, or `RFI-7`. Office: quotes and invoices by number, title, client name / company / email (`client->>…` filters); change orders by title / description or `CO-3`. Technicians: the money types aren't queried |
| `get_job` (extended) | `job_id` | Adds client contact (office: company and billing address from the latest document's client), site address, labels, notes, location, products per type, closets / racks, and **health** (`jobSummary`, as the Overview card: devices, checklists, tasks, photos, logs; office: estimate total and unpriced lines; the next step with the app's link) to the takeoff |
| `list_pins` | `job_id`, `floor?`, `type?`, `room?` (words), `tentative?`, `install_status?`, `text?`, paging ≤ 300 | Every live pin on a live floor: floor, label, type / code / category, room, count, tentative, mount, product (pin or job), cables, closet, circuit, install (status, by, at, test), notes, x/y, photo count and a link to its photos; plus the filtered devices counted by type. No prices |
| `get_wiring` | `job_id`, `floor?`, `include_ports?` | Cable feet and home runs per type (job and per floor, `computeTakeoff`), home runs per closet with cable types, runs and feet (`portSchedule`), LED / stair runs (type, feet, zone, switch); `include_ports` adds the port schedule (≤ 500 rows) |
| `get_install_progress` | `job_id` | `progressTotals` and `progress` by floor, category and closet (counts per status, % done = tested + verified, or wired + verified when the company's install steps are "wired only", cable runs alongside; `install_steps` says which) and `issues` with note, who and when |
| `list_tasks` / `get_task` | Job or all, `status?[]`, `include_closed?`, `assignee?`, `due?` (overdue, today, week, none), `floor?`, `pin_id?`, `text?`, paging / `task_id` | The app's `filterTasks` + `sortTasks(due)`; open ones by default. Number, title, status, priority (high / medium / low), assignee, due, overdue, floor, room, pin, open checklist items, photos, link. `get_task`: description, checklist, photos with links, comments, history |
| `list_photos` / `get_photo` | `job_id`, `tag?` / `tags?`, `pin_id?`, `room?`, `kind?`, `since?`, `until?`, `text?`, paging / `photo_id` | Metadata (who, when, caption, tags, room, floor, device, GPS, video length, before photo, comment count, link), newest first; `annotations` aren't read. `get_photo` adds comments and an MCP `image` block of `<job>/<imageId>` from the `plans` bucket (a video's poster frame; never the clip) when ≤ 3 MB and sniffed as JPEG / PNG / WebP / GIF (HEIC and the rest: a note instead) |
| `list_checklists` / `get_checklist` | `job_id` / `checklist_id` | `checklistProgress`; items with ticked, complete (photo rule), who / when, note, assignee, due, photo count |
| `list_daily_logs` / `get_daily_log` | `job_id`, `since?`, `until?`, `text?`, paging / `log_id` | Date, title, author, signed, weather, crew, man-hours, delays, safety, text; the full daily report in `get_daily_log` |
| `list_forms` / `get_form` | `job_id`, `status?` / `form_id` | `formProgress`; answers field by field (tables as rows, calcs worked out, photos and signatures summarized) |
| `list_rfis` / `get_rfi` | Job or all, `status?`, `overdue?`, paging / `rfi_id` | RFI-007, subject, status, waiting on, due / overdue, recipient, impacts, dates; question, suggestion, answer. `share_token` and `sender` (the frozen logo) are never read |
| `get_schedule` | Job or all, `weeks?` ≤ 12, `all?`, `today?` | `lookahead` items with `itemStatus`, progress, crew, hours, predecessors, notes; one job: `all` for every item and `schedulePercent` |
| `list_files` | `job_id`, `text?` | Job files: name, type, size, added, and a link to Field › Files. Contents aren't read |
| `list_invoices` / `get_invoice` | Job or all, `status?` (as the app shows it, `displayStatus`), `since?`, `text?`, paging / `invoice_id` | Invoices and credit notes: number, type, status, client, dates, days overdue, total, paid, balance, the list's open and overdue balance. `get_invoice`: lines, fees, taxes, deductions, totals, payments (`sales_document_payments`), credit notes against it, `paymentSummary`. Office only |
| `list_documents` | Job or all, `kind?`, `status?`, `since?`, `text?`, paging | Every quote, invoice and credit note. Office only |
| `get_job_billing` | `job_id` | `jobBilling` with `contractSummary(0, change orders).approved`, as Money › Invoices: approved quote, approved and pending change orders, contract, billed, paid, unpaid, left to bill, the invoices. Office only |
| `list_change_orders` / `get_change_order` | Job or all, `status?`, paging / `change_order_id` | CO-003, title, reason, status, `changeOrderTotals`, schedule days, dates, approver; lines at client prices (`sellLines`, cost where marked up). `share_token` and `public_view` are never read. Office only |
| `list_price_list` | `category?`, `search?` | Device types with unit and labor prices and their products, cable prices per foot and cable products, pricing settings. Office only |
| `get_company` | — | Company details (`company_settings`; never the logo), trades (`teams.trades`, or the solo `trades` preference), the caller's role, team names and roles (emails for the office), and for the office the invoicing settings (labels, number formats, terms, taxes, deposit, validity; never the payment / bank block) and pricing defaults |
| `add_task` | `job_id`, `request_id`, `title`, `description?`, `floor?`, `x?`, `y?`, `pin_id?`, `room?`, `assignee?`, `due?`, `priority?`, `category?` | A task built with `newTask` (status open, a "created" history line by the person), numbered `nextTaskNumber` over every task of the job, deleted ones too. `pin_id` takes the device's floor, spot and room. `assignee` must name a team member (whole name, or a first name only one person has; solo accounts take any name) so it reaches their My Tasks. Idempotent per `request_id` |
| `add_job_note` | `job_id`, `request_id`, `text`, `date?`, `title?` | A **new** `job_logs` row for that day (author = the person's team name, `report` null). Existing logs, signed or not, are never changed: appending would be a read-modify-write on a last-write-wins row and would clear a signature; the app already allows several logs a day. `date` defaults to today in UTC. Idempotent per `request_id` |
| `set_job_status` | `job_id`, `status` | estimate / approved / installed, one PATCH of `status` + the app's edit stamp, checked after. Office only (the app's picker is open to everyone; the connector keeps it to the office) |

Answers are compact JSON (no indentation) with null fields left out (`compact` in `rpc.ts`; absent means none), the
same object as `structuredContent`. Every record carries a `link` built with `jobHref` and only the params the app
reads (`task`, `photo`, `device`, `doc` + `step`, `section`, `form`); change orders, RFIs, logs, checklists, the
schedule and files link to their list (the app has no per-record param for them). Overdue and look-ahead use today's
date in UTC unless a date is given. Soft deletes: every read asks `deleted=eq.false` and drops deleted rows again
after mapping; company-wide lists also leave out rows of deleted jobs (`project_id=not.in.(…)` while there are ≤ 100
deleted jobs, and in memory against the live jobs either way).

All inputs are JSON Schema with `additionalProperties: false`; bad arguments come back as a tool error the model can
read. Not read-only: `create_draft_quote`, `add_pins`, `add_task` and `add_job_note` (`destructiveHint: false`,
`idempotentHint: true`), `update_pins`, `delete_pins`, `set_job_product`, `set_job_status`, `update_draft_quote`,
`delete_draft_quote` and `set_estimate_prices` (`destructiveHint: true`: they change or delete existing things;
`idempotentHint` true except `update_draft_quote`, whose adds need a `request_id`). No tool accepts a `deleted` field:
deleting has its own tools.

## Walking a job with Claude

The person walks the site and talks; Claude keeps the plan up to date:

1. `list_jobs` → `list_floors` (usually Attic, 2nd floor, 1st floor, Basement, Outdoor).
2. `get_floor_plan` for the floor they're on: Claude sees the plan image and the pins already there.
3. `add_pins` with the type ("C", "W", "outdoor camera", "outdoor speaker", "landscape light"…), the room, and x/y read
   off the image, or without x/y: then the pins go in a staging row along the top edge and the person drags them into
   place in the app.
4. `update_pins` to move a pin, fix its room or label, make it a count pin, mark it optional, or give it its own product;
   `delete_pins` (preview first) to take one off.
5. `set_job_product` to pick the product for a type across the job (e.g. which access point every W pin gets).
6. `get_job_estimate` to read the price, `set_estimate_prices` to match a price already given, then `create_draft_quote`
   (with `alternatives` to show cheaper or different products as options) and `update_draft_quote` to adjust its lines,
   for the office to review and send.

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
lapsed subscription ("…read-only…"), no access. Writes (draft quotes, pins, the job's products, tasks, log notes, the status) go through PostgREST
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
