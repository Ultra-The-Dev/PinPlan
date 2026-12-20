# Quotes, invoices and credit notes

PinPlan's own estimating / invoicing, for companies that don't use Billdu or QuickBooks. This page is the contract for
the web app, the database and the iPad app (which mirrors it). Code: `src/lib/documents.ts` (pure logic),
`src/lib/docFromEstimate.ts` (estimate → quote), `src/lib/docActions.ts` / `src/lib/docSettings.ts` (web I/O),
`supabase/migrations/20261122000000_documents.sql` (schema, RLS, RPCs), tests in `tests/documents.test.ts`,
`tests/documentEmail.test.ts` and `supabase/tests/documents_test.sql`.

## Concepts

- **One document model, three kinds**: `quote`, `invoice`, `credit_note`. "Estimate", "Quote" and "Proposal" are the
  same thing to an installer, so there is a single `quote` kind whose title is a company setting
  (`kinds.quote.label`, default "Quote"; accounts still on the old untouched "Estimate" / `EST-{0000}` default move to
  "Quote" / `Q-{0000}`, see `hasLegacyQuoteDefault`; settings saved since carry `version: 2`) and can be overridden
  per document (`title`).
- Documents **belong to a job** (`project_id`). Access follows the job: `is_project_member(project_id) and not is_tech()`.
  Technicians never see money (no rows, no settings, no links; the app hides the Billing tab and /invoices).
- Documents are **frozen copies**: a quote made from the Estimate tab copies its lines; editing the quote never changes
  the estimate, and vice versa.
- **Local-first**: documents and payments live in IndexedDB (Dexie tables `salesDocs`, `salesPayments`) and sync like
  every other job table (`syncMap.ts`, pushed after `projects`). Deletes are soft. Only **drafts** can be deleted;
  issued documents are **voided** (their number stays used).

## Tables

### `sales_documents` (Dexie `salesDocs`, type `SalesDoc`)

| column | type | notes |
|---|---|---|
| `id` | text pk | client id (nanoid) |
| `project_id` | text → projects | |
| `owner_id` | uuid | **server-set**: the company (job owner's team owner, or the job owner when solo). Never sent by apps. |
| `kind` | text | `quote` · `invoice` · `credit_note` (fixed once numbered) |
| `title` | text? | overrides the kind's label |
| `number` / `number_seq` | text? / int? | **server-set** when issued (see Numbering). Apps send `number` but it's ignored. |
| `status` | text | see Statuses |
| `issue_date`, `due_date`, `valid_until` | date? | `YYYY-MM-DD`; due for invoices, valid-until for quotes |
| `terms_days` | int? | payment terms (0 = due on receipt; 7/15/30/45/60 or any) |
| `client` | jsonb | `DocClient` `{name, company?, email?, phone?, billingAddress?, siteAddress?}` (snapshot, not a link) |
| `lines` | jsonb | `DocLine[]` (below) |
| `discount` | jsonb? | `Adjust` `{type: "pct"|"fixed", value}` — before tax |
| `taxes` | jsonb | `DocTaxRate[]` `{id, name, rate, changeOrderId?}` (rate in %, e.g. 8.875; `changeOrderId`: a billed change order's own tax, below) |
| `fees` | jsonb? | `DocFee[]` `{id, label, amount, taxable?}` (shipping, permits) |
| `deposit` | jsonb? | `Adjust` — deposit asked for (quotes: on acceptance) |
| `deductions` | jsonb? | `DocFee[]` — final invoices: amounts already invoiced, taken off **after** tax |
| `currency` | text | ISO 4217 |
| `notes`, `terms`, `footer` | text? | shown to the client |
| `internal_notes` | text? | **never** shown to the client (not in the snapshot) |
| `options` | jsonb? | `DocOptions` `{detail?: "lines"|"sections", columns?: Partial<DocColumns>, template?: "classic"|"modern"|"compact", plansUrl?, requireSignature?, sectionSubtotals?}` |
| `subtotal`, `discount_total`, `tax_total`, `total`, `amount_paid`, `balance_due` | double | denormalised by the app (`withTotals`) for lists; `amount_paid` includes credit notes |
| `source` | text | `manual` · `estimate` · `quote` · `invoice` · `duplicate` |
| `converted_from` | text? | the document this came from (quote → invoice, invoice → credit note, duplicate) |
| `invoice_type` | text? | `standard` · `deposit` · `progress` · `final` |
| `billed_pct` | double? | deposit / progress % of the quote |
| `share_token`, `share_hash` | text? | current client link token and a fingerprint of what it shows (stale-link warning) |
| `sent_at`, `viewed_at`, `responded_at`, `voided_at` | timestamptz? | |
| `signer_name`, `signature`, `client_note` | text? | **server-set** client answer (signature = PNG data URL ≤ 400 kB) |
| `payment_method` | text? | **server-set** when the client approves: `zelle` · `check` · `wire` · `cash` · `unsure` (information only; nothing is charged). Same column on `proposals`. |
| `paid_at` | date? | day the invoice was paid in full |
| `created_at`, `updated_at`, `deleted`, `synced_at` | | as every synced table |

`DocLine`: `{id, kind?: "item"|"section", description, details?, sku?, qty, unit?, unitPrice, discount?: Adjust,
taxable, taxIds?: string[] (subset of the document's taxes; null = all), optional?: boolean, key?: estimate line key}`.
A `section` row is a heading; the items after it belong to it. With `options.sectionSubtotals === true` (set on every
new document; absent on documents saved before it, which keep their look; editor: "Show each section's subtotal") an
itemized document shows a "<Section> subtotal" row after each section's lines (`docRows`, used by the PDF, the client
page, the preview and the editor; not in "section totals only" mode, not for an empty section, not when only one
section has counted lines). The snapshot carries `sectionSubtotals: true` only when on, so older links keep their hash.
Editor (`LineEditor`): type in a heading to rename it; "Add section"; each line's "Move to section…" picker
(`moveToSection`); a heading's arrows move the whole section (`moveSection`); deleting a heading keeps its lines; "Group
by category" (`groupLinesByCategory`, with Undo) re-sorts typed lines by estimate key, catalog name / product SKU or
words (labor, prewire, cable, camera), keeping renamed headings ("Networking", "Cameras", "Cabling").

### `sales_document_payments` (Dexie `salesPayments`, type `DocPayment`)

`id`, `project_id`, `document_id`, `amount` (+ payment, − refund), `paid_on` (date; app field `date`),
`method` (`cash` · `check` · `card` · `ach` · `zelle` · `other`), `reference`, `note`, `voided` (kept, not counted),
`created_at`, `updated_at`, `deleted`, `synced_at`. After any change the app recomputes the invoice
(`paymentSummary` → `amount_paid`, `balance_due`, `status`, `paid_at`) and saves it.

### `document_settings`

One row per company: `owner_id` (= `my_billing_owner()`), `config` (`DocumentSettings` JSON), `updated_at`, `updated_by`.
Readable by the office, written by owner/admins (and solo users). The apps cache it (web: `AppSettings.documents`);
newest `updatedAt` wins. Number formats in `config.kinds.<kind>.format` / `.yearlyReset` drive the server's numbering.

`DocumentSettings`: `kinds.{quote,invoice,credit_note}.{label, format, yearlyReset, terms, notes, footer}`,
`paymentTermsDays`, `quoteValidDays`, `depositPct`, `lateFee`, `taxes[] {id,name,rate,default}`, `laborTaxable`,
`currency`, `locale`, `columns {qty,unit,unitPrice,discount,tax,sku,lineTotal}`, `grouping`
(`category`|`floor`|`room`|`flat`), `detail`, `lineDetails`, `template`, `payment {instructions, bank, zelle,
checkPayable, payUrl}`, `signatureOnQuotes`, `reminders {enabled, daysBeforeDue, daysAfterDue[]}`, `updatedAt`.
Defaults: `DEFAULT_DOC_SETTINGS`; always read through `normalizeDocSettings`.

### `document_counters`

`(owner_id, kind, period)` → `next_value`. `period` = the year for yearly-reset formats, else 0. No RLS policies: only
the functions below touch it.

### `document_links`

Published client links: `id` (token, ≥ 20 chars), `document_id`, `project_id`, `owner_id` (publisher),
`snapshot` (`DocSnapshot`, frozen), `status` (`active` · `revoked`, one-way), `viewed_at`, `view_count`,
`responded_at`, `response_notified_at`. Apps may only insert and revoke; the stamps are the server's.

## Statuses

Stored: `draft → sent → viewed → accepted | declined` (quotes) and
`draft → sent → viewed → partially_paid → paid` (invoices), any issued document → `void`. Credit notes: `draft → sent`.

"Issue" is called **Finalize** in the apps: it gives the document a number and locks its prices (stored status
`sent`). It doesn't send anything: until the client has it, it shows as **Ready to send**.

Never stored, worked out by `displayStatus(doc, today)`:
- `ready` ("Ready to send"): finalized (`sent`) but `wasSent(doc)` is false, i.e. no `sent_at` (set when a client
  link is published, the document is emailed, or the office presses "Mark as sent"), no `share_token`, never viewed
  or answered. No database enum change: it is derived.
- `overdue`: a sent invoice (not paid/void) with `balance_due > 0` and `due_date < today`;
- `expired`: a sent `sent`/`viewed` quote with `valid_until < today`.

`accepted` is shown as **Approved** everywhere the office or the client sees it.

Invoice status after money changes (`invoiceStatus`): `paid` when `total > 0` and balance ≤ 0; `partially_paid` when
anything was paid or credited; otherwise back to `viewed` / `sent`. Drafts and void never change.

The database keeps the client's answer: once `responded_at` is set, a device pushing an older copy cannot clear the
signature or move the status back to draft/sent/viewed; `viewed_at` sticks the same way. Apps cannot write a signature.
The office may still mark a quote approved/declined by hand (no signature). A quote the client signed is read-only in
the app (duplicate it to change it).

## Money

`documentTotals(doc)` — every step rounded to cents, half away from zero (`money`, same as the estimate):
1. each item: `gross = money(qty × unitPrice)`, line discount (% or fixed, never past the line), `net`;
   `optional` items are listed but not counted;
2. `subtotal` = Σ net of counted items; per-section totals for "section totals only";
3. document `discount` (% of subtotal or fixed) — spread over the lines in proportion, so tax is on the discounted
   amount;
4. `fees` added; taxable fees join the tax base;
5. each tax: `base` = Σ (net × (1 − discount share)) of taxable items that the tax applies to (+ taxable fees),
   `amount = money(base × rate / 100)`. A change order's own tax (`changeOrderId` set) takes only the lines whose
   `taxIds` name it, and no fees;
6. `grossTotal = subtotal − discount + fees + Σ taxes`; `total = grossTotal − Σ deductions`;
7. `deposit` = % of total or fixed.

Payments: `paid` = Σ non-voided payments (refunds negative); `credited` = Σ totals of issued, non-void credit notes
whose `converted_from` is the invoice; `balance = total − paid − credited`.

## Numbering

Formats use `{YYYY}` `{YY}` `{MM}` and `{0000}` (zero-padded to that many digits, never cut) or `{#}` (bare); a format
without a counter token gets `{0000}` appended. Defaults: quotes `Q-{0000}`, invoices `INV-{YYYY}-{0000}` (restarts
each January), credit notes `CN-{0000}`. `formatDocNumber` (TS) and `format_document_number` (SQL) are the same function.
The database's own fallback when a company has no `document_settings` row is still `EST-{0000}`
(`document_number_format`), so the web app saves the company's settings on its first pull (`pullDocSettings`), and
saves a copy still on the old untouched quote default back as `Q-{0000}`.

Numbers are unique per company and per kind (unique index `(owner_id, kind, number)`), **given only by the database**:
- the row guard numbers a document the moment it arrives (insert or update) with `status <> 'draft'` and no number,
  taking the next value from `document_counters` under a row lock and skipping numbers already used;
- an upsert of an existing row is numbered on its UPDATE step only, so syncing never burns numbers;
- numbering bumps `updated_at`, so the issuing device's next pull receives the number (and the web pull also merges a
  server number into a local row that looks newer — clock skew).

**Offline**: issuing sets `status = 'sent'` locally; the list and editor show "number pending" / "number comes on the
next sync" until the row has synced. Nothing else waits on it (PDF and preview show "—"). A client link needs the cloud,
so publishing first syncs and then reads the number back. Without cloud sync at all (single-device mode), the device
numbers documents itself from a local counter.

`set_document_next_number(kind, n)` (owner/admin) moves the counter for the current period; `document_numbering()`
returns `{kind: {next, preview}}` for Settings.

## Conversions

- **Estimate → quote** (`quoteFromEstimate`): the job's priced estimate (`projectEstimate`) → lines, grouped by
  - `category` (catalog categories in order, with cameras / recorders / camera displays in their own "Surveillance"
    section after Security (`isSurveillanceDevice`, a document rule: the catalog keeps them under Security); then
    "Pre-wire & cabling" (cable, the labor to pull it, charges named "prewire"), "Labor" (device labor when labor is priced
    separately, and charges named "labor"), Infrastructure, Additional items). An approved proposal becomes a quote
    sectioned the same way (unless it was approved with section prices only). Documents made before keep their headings.
  - `floor` (one section per sheet; each line's quantity split over the floors its markers / LED runs / home runs are
    on, exact integers by largest remainder; feet to 0.01),
  - `room` (`Floor · Room` when there are several floors; LED by floor; cabling in one section),
  - `flat`.
  Options: device details under each line (rooms / labels), "section totals only", list optional "?" items.
  Unpriced lines are left off (as on the estimate PDF). Labor lines (and added charges marked as labor) are untaxed
  unless `laborTaxable` (`quoteLineTaxable`).
  **Tax parity**: with the job's `pricing.taxPct` (`quoteFromEstimate(…, pricingTaxPct)`) and no default taxes in the
  company settings, the quote gets one "Sales tax" at that rate on exactly the lines the estimate taxes (each
  `ComputedLine.taxable`: material yes, labor per the pricing's "Charge sales tax on labor" (`PricingSettings.taxLabor`,
  absent = yes), a line's own `EstimateLine.taxable` either way), so the quote total equals `estimate.total`
  (tests/moneyFlow.test.ts, tests/estimateTax.test.ts). With the company's own default taxes, those are used (labor
  taxed only when both `laborTaxable` and the pricing say so; a line's own choice wins) and the new-quote dialog shows
  both totals and warns when they differ. Client proposals carry `taxable: false` on untaxed lines; `proposalTotals` and
  `respond_proposal` (20261217001000_estimate_line_taxable.sql) tax only the others.
- **Approved proposal → approved quote** (`quoteFromProposal`): when the client approves a proposal link, the Pricing
  tab saves one quote (id `quote-from-<proposal token>`, so two devices never make two) from `proposal.snapshot`:
  its lines and prices by group, the options the client ticked counted (others listed as optional), the proposal's tax
  % on every line and its deposit %. Status `accepted`, locked. The signer, signature, answer time, note and chosen
  options are kept in `options.approval` (the answer columns are written by the server only and are cleared on an app
  insert). Its total equals `accepted_total`. The panel then offers **Bill the deposit ($X)**, which opens the invoice
  dialog in deposit mode (`/project?…&tab=billing&doc=<id>&bill=deposit`).
- **Quote → invoice** (`invoiceFromQuote`): `full` (all counted lines), `deposit` / `progress` (one untaxed line for
  pct % of the quote total, taxes included), `amount` (one untaxed line for a set amount, "Custom amount"), `lines`
  (chosen lines, with their headings), `final` ("Remaining balance": all lines, with the quote's discount, fees and
  taxes, plus `deductions` for each earlier non-void invoice from the quote, less any change orders billed on it).
  Deposit + progress + final add up to the quote total to the cent. Never negative: when more was billed than the
  quote comes to, the newest deductions are cut down so the quote part is 0.00 (change orders on it still bill in
  full), as the dialog's preview shows. The dialog shows Deposit · Remaining balance ·
  Custom amount, with Progress (%) and Selected lines under "More options".
- **Approved change orders** (`addChangeOrders`, `billableChanges` in changeOrders.ts): "Include approved change
  orders" (on by default for the remaining balance) adds each approved, not-yet-billed change order as its own section
  ("CO-002 — Extra cameras") at the client's prices. Each taxed change order gets a tax line of its own at its rate
  ("Sales tax — CO-002", `changeOrderId` set; fees stay out of its base), so the invoice adds exactly the change
  orders' approved totals and "Left to bill" reaches 0.00 (one tax shared by several change orders, or with the
  quote's lines, rounds their combined base once and could be a cent off). The invoice's own taxable lines are pinned
  to the taxes they had (`taxIds`). A state + county split on the quote is not reused: the change order's tax is the
  one rate it was approved at. Invoices issued before this keep their shared tax lines and totals. The invoice records
  `options.changeOrderIds` (so each change order is billed once: `billedChangeOrderIds` over non-void invoices) and
  `options.changeOrderAmount` (what they added after tax, left out of later remaining-balance deductions). "Bill this
  change" on an approved change order makes an invoice for it alone (`invoiceFromChanges`). Not on an invoice with a
  document discount (it would spread over the changes): those are billed on their own.
- **Invoice → credit note** (`creditNoteFor`): its lines, to edit down; once issued it reduces the invoice balance. An
  invoice with deductions (a final invoice less its deposit) gets what that invoice owes instead, split by tax
  treatment: one "Credit against INV-…" line per group of the invoice's net amounts (after discount, fees included)
  that carry the same taxes, each scaled by total ÷ total before deductions, on the invoice's own taxes. So the
  credit's tax is tax at the invoice's rates (exports reverse it on the tax item / account) and the credit comes to
  exactly the invoice's total; a cent of rounding goes on the untaxed part, or (rarely) a "Rounding" line. Credit notes
  issued before this (one untaxed line) keep their totals.
- **Duplicate**: a fresh draft (no number, link, answer or payments).

## Client link

Publishing (`publishLink`): issue if draft → sync → read the server number → `buildDocSnapshot` → insert into
`document_links` → save `share_token`/`share_hash` on the document → only then revoke the previous link.
`DocSnapshot` holds everything the page shows (business, client, lines with nets, sections, totals, taxes, notes, terms,
footer, payment instructions, layout, columns) — never internal notes or payments.

RPCs (security definer, `anon` + `authenticated`):
- `get_document(p_token) → jsonb | null`: `{snapshot, kind, status, number, total, amountPaid, balanceDue, dueDate,
  validUntil, respondedAt, signerName, clientNote, paidAt, expired, overdue}` (live money and status, frozen lines).
  Marks the document `viewed` (from `sent`) and counts the view. Null for unknown / revoked / deleted.
- `respond_document(p_token, p_accept, p_name, p_signature, p_note, p_payment_method) → jsonb`: quotes only, once,
  before `valid_until`; accepting needs a name, and a signature when `snapshot.requireSignature`. `p_payment_method`
  is saved on accept (`client_payment_method()` normalizes it). Apps retry without it while the database is older
  (`missingNewArgs`, `src/lib/clientApproval.ts`). `respond_proposal` (the `/p` pricing proposal) works the same way.

### Proposal look (quotes)

`DocTemplate` "proposal" (Settings › Documents › Layout, or per quote): quotes only; invoices and credit notes with it
show the classic look. PDF (`ProposalPdf.tsx`): a cover page (logo with a rule under it, company block on the right,
the title, job address, a scope line of the section names, Prepared for / Date / Valid until, a Total box with the
deposit, the notes as "Overview"), then one table per section (Item, Qty, Unit price, Total; details under the item)
with a "<Section> total" row, then a Summary page (one row per section, subtotal, discount, fees, tax, total,
deposit), terms, the changes disclaimer, signature and a closing contact line. Footer on every page: company, address,
phone, website · job address, page. The client link (`ProposalView.tsx`, through `DocView`) shows the same sections and
summary under a white cover (`Cover plain`) instead of the brand band. Grouping: `src/lib/proposalLayout.ts`.

### Accept and sign (both `/d` quotes and `/p` proposals)

- The client must pick how they'll pay the deposit (`PayMethodPicker`; Zelle, check, wire / bank transfer, cash; the
  old "Not sure yet" choice is gone, but answers that already have it still read fine),
  reads the **changes disclaimer** (`DocumentSettings.changeTerms`; empty string = none, unset = `DEFAULT_CHANGE_TERMS`),
  types their name, signs (drawn, or "Type your name instead") and ticks the box. Settings → Documents has the
  disclaimer text and "Ask how they'll pay when they approve" (`askPaymentMethod`, default on). Neither is in
  `snapshotHash`, so changing them does not flag old links as stale.
- **By category** (`src/lib/categorySummary.ts`): right above the subtotal, what each part of the job comes to,
  before tax. Proposals (`/p`) store each line's `category`: the catalog category for a device's material and labor
  alike (cameras and recorders as Surveillance, apart from the alarm), cable and pulling under Pre-wire & cabling,
  added charges by the words before a colon, else pre-wire / labor words, else Additional items. Quote links and their
  PDFs (`/d`) use the quote's section headings ("Group by category"). Nothing on invoices, on quotes without headings,
  when the quote already shows one price per section, or with only one category. Proposals sent before this show none.
- After approving, the page shows the chosen method and how to pay (only that method's details, `shownPayment`), and
  the PDF button gives the signed copy (signature, name, time, payment method).
- **Draft deposit invoice** (`autoDepositFor` in `src/lib/autoDeposit.ts`): an accepted quote answered on or after
  `AUTO_DEPOSIT_SINCE` with a deposit and no invoices yet gets a draft deposit invoice `deposit-<quoteId>` (never
  sent; the office checks and sends it). It is made once; deleting it does not bring it back. The server makes it
  (below); the web's Money tab (`useAutoDepositInvoice`) still makes the same one if it gets there first.
- **Mark approved by the office** (`src/lib/officeApproval.ts`; the client said yes by phone, text or in person): on a
  quote (DocEditor) or on a client link not answered yet (ProposalPanel, which makes the link's own quote
  `quote-from-<token>` with the optional items as sent). A dialog asks, optionally, how the client said yes and how
  they'll pay; the quote gets `options.officeApproval {at, note, paymentMethod}` (the time it was marked), the same
  draft deposit invoice as a client's approval (`approvedAt` reads the stamp), and the job moves from Quoting to
  Approved. Nothing is sent. If the client later signs that link, the server adds the signature, answer time and
  payment method to the same quote (no second quote or deposit).
- **Complete** (`src/lib/jobStage.ts`, iOS `PinPlanCore/JobStage.swift`): jobs go Quoting › Approved › Installed ›
  Complete. Complete is not stored (no new job status, so older apps and the database are unchanged): an installed job
  shows it once it has invoices, none a draft, all paid, and every approved quote billed to its total. The jobs list
  has a Complete tab (shown once a job is complete); the job's status picker still offers only the stored three.
- **Emails**: the office email shows "Paying by"; once it is sent, the client gets a signed-copy email
  (`clientApprovedCopyEmail`) when the snapshot has their email and the company has a business email (reply-to).
- Approved quotes show "Send to Billdu", which opens Money › Pricing at the Billdu section.

### When a client answers (server: `src/lib/server/approvals.ts`, migration `20261218001000_approval_flow.sql`)

The client page calls `/api/notify/proposal-response` or `/api/notify/document-response` right after the answer; a
backstop (`/api/cron/approvals`, every 10 minutes from the Worker's cron) finishes any answer that wasn't. For an
answer on or after `AUTO_DEPOSIT_SINCE`, once (`approval_processed_at`, stamped last and only by the server):

1. a `/p` proposal becomes the job's approved quote `quote-from-<token>` (`quoteFromProposal`: the frozen lines, the
   signature, the payment method), unless the office already handled it by hand (`approvalNeedsQuote`);
2. the draft deposit invoice (above), from the deposit on the quote the client signed;
3. the job goes from `estimate` to `approved`, and the options the client picked are switched on;
4. a `notifications` row for the company owner and the team's owners and admins (`office_recipients`), shown by the
   bell (web `NotificationBell`, iOS `NotificationsView`), and a phone banner (`src/lib/server/apns.ts`; needs
   `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8`; iOS registers through `register_push_device`). Rows hold values
   (`params`), never sentences: each app words them in its language, and banners use `loc-key`s from
   `ios/PinPlan/Localizable.xcstrings`.

Declines only do step 4. Every write is an insert that ignores rows already there, so a draft the office edited or
deleted is never touched, and a rerun sends no second banner. A company whose subscription lapsed gets step 4 only.
The email to the office and the client's signed copy are unchanged (they still need email set up; the steps above
don't).

**Signed copy on file**: when an office browser opens the job's Money tab, `useSignedCopy` files the signed quote PDF
in the job's Files (`job_documents` id `signed-<quoteId>`, "Signed quote Q-0012 — Client — 2026-12-18.pdf"), once.
PDFs are drawn in the browser (react-pdf on the Worker hasn't been tried), so until an office browser opens the job,
the signed quote is in Money (with the signature) but not yet in Files; the iPad app doesn't file it itself.

Office RPCs (`authenticated`): `issue_document(p_id) → number`, `document_numbering()`, `set_document_next_number`.

## Email (needs `RESEND_API_KEY`, `EMAIL_FROM` and `PINPLAN_APP_URL`; `GET /api/email/status`)

Emailing a quote, invoice, reminder or receipt also needs the company's **business email** (Settings → Company): it
is the reply-to address, read from the link snapshot (`snapshot.business.email`). Without a valid one the route
answers 400 `business_email_required` and nothing is sent: client mail never replies to PinPlan. (The route's message
still names the old section, "Settings → Business"; it is now Settings → Company.) A link published before the email
was added keeps the old snapshot, so the office chooses **Update link** on the document, then sends again. The
sender's own account must be confirmed, and the company's daily email limits apply (`src/lib/server/sendGuard.ts`).

- `POST /api/documents/email {documentId, token, to, kind: "document"|"reminder"|"receipt", message?}` — office only;
  reads the link and document with the caller's token (RLS). Sends the company-branded email with the link (and the
  pay-online link for invoices); replies go to the business email on the snapshot.
- `POST /api/notify/document-response {token}` — called by the client page after an answer; emails whoever published
  the link, once (`response_notified_at` claim).

## Pay online

`payment.payUrl` is the company's own link (Stripe Payment Link, Square, PayPal…) with `{amount}` (balance, 2 decimals),
`{number}` and `{currency}` filled in (`payUrl()`); only http(s) links are used.

**Online payments** ([payments.md](payments.md)): when the company has connected its own Stripe account, the client
link shows "Pay $X by card" for the balance (Stripe Checkout, a direct charge on the company's account). The server
records the payment from Stripe's webhook as an ordinary `sales_document_payments` row (`stripe_<payment intent>`,
method `card` or `ach`), once and never above the balance (any excess is refunded), so the money trigger works out the
invoice exactly as for "Record payment". `get_document()` returns `payOnline {available, ach, payable, processing,
paidOnline}`. Otherwise record payments with "Record payment".

## Job money at a glance

`jobBilling(docs, approvedChanges)`: the approved quote is the **newest** approved one (`latestApprovedQuote`; a newer
approval supersedes older ones, a proposal approval counts by `options.approval.respondedAt`). Contract = that quote +
approved change orders; Billed = finalized invoices less credit notes; Left to bill = contract − billed (never below
0). The Money tab shows Approved quote · Billed · Left to bill · Unpaid; Job health shows "Quote approved · $X of $Y
billed"; change orders compare against the approved quote ("Approved quote" → "Approved changes" → "New contract
total", or "Job pricing — Not approved yet" without one). Billdu documents are not counted.

## Reminders

`reminderDue(doc, settings.reminders, today)` flags sent invoices (`wasSent`) `daysBeforeDue` before the due date and
on/after each of `daysAfterDue`. The Invoices page lists them; sending is one click (email "Payment reminder"). No scheduled sending.

## Billing lock

`sales_documents`, `sales_document_payments` and `document_links` have the `job_write_guard` trigger: a lapsed
subscription makes them read-only like every job table; `issue_document` checks it too.

## iPad / iPhone

The native app pulls `sales_documents` and `sales_document_payments` for people who see prices (never for
technicians) and lists them under **Job → Quotes & invoices** (number, status worked out like `displayStatus`, total,
balance due). From there the office can also **make and change** them; the app still never writes these tables
through sync (they stay `SyncMap.pullOnly`). Every change is one call to the server, which runs the web's own code
as the signed-in person (their token, RLS), so numbers, money, client-link snapshots and their hashes are the same as
on the web:

- `POST /api/app/documents {action, …}` (office only; `src/lib/server/appDocuments.ts`, tests in
  `tests/appDocuments.test.ts`): `create_quote {jobId, requestId}` (from the job's pricing, `quoteFromEstimate`),
  `create_blank {jobId, kind, requestId}`, `save {id, stamp, patch}` (drafts, and finalized documents the client
  doesn't have yet; only `EDITABLE_FIELDS`; refused when `updated_at` moved since `stamp`), `send {id}` (finalize so
  the database numbers it, publish a `document_links` row from `buildDocSnapshot`, revoke the old link),
  `invoice_from_quote {id, requestId, how: deposit|progress {pct} | amount {amount} | full | final}`,
  `record_payment {id, requestId, amount, date, method, reference?, note?}` (the money trigger works out the
  invoice), `answer {id, accepted, note?, paymentMethod?}` (the web's Mark approved / Mark declined; approving stamps
  `officeApproval`, drafts the deposit invoice and approves the job, answering `{document, deposit}`; an approved
  quote isn't declined), `approve_proposal {id, note?, paymentMethod?}` (Mark approved on a client link: its quote,
  deposit and job, as on the web), `void {id}`, `delete {id}`. `requestId` makes a retry find what the first try made. Answers
  `{document, url?, created?}`; the app keeps `document` at once (`EditorModel.applyServerDocument`) and syncs.
- Emailing the link is the web's `POST /api/documents/email`.
- App code: `ios/PinPlan/Money/` (`QuotesInvoicesView`, `DocumentDetailView`, `DocumentEditView`,
  `DocumentSheets`, `DocumentsService`); the pure part (editable fields that keep every line key the web wrote, the
  change to send, request bodies, which actions to offer) is `ios/PinPlanCore/Sources/PinPlanCore/DocEditing.swift`
  with `DocEditingTests`. Needs a connection. An approved quote shows the web's banner (who approved and when, how
  they'll pay, the client's note, then Bill the deposit / Bill the rest); an approved client link opens the approved
  quote the server made from it (`quote-from-<link>`). The company's usual deposit and quote validity are read and
  saved in `document_settings.config` (`QuoteDefaults`, Settings › Quotes). Credit notes, change orders, several taxes
  on one document and the rest of the document settings stay on the web.
- The company details in an app-published snapshot come from `company_settings` (name, address, phone, email,
  website, terms, logo). Colours and tagline live on each web device, so the web may offer "Update link" for a link
  the app published.
- The estimate's "Invoiced so far" bar adds issued invoices (less credit notes, before tax) to Billdu invoices.
  Read-only code: `ios/PinPlanCore/Sources/PinPlanCore/SalesDocs.swift`.
