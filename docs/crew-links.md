# Employee log (crew links)

The office sends the install crew a link (`/w?t=…`, no login, no app). The crew sees the job's address and plans
with every device's letter, what it is, the cable it needs, where it runs to and the office's notes, and ticks each
device when its cable is run, one at a time or a whole room at once. Each tick is saved with the name typed on that
phone and the server's time, so a month later the office knows when every cable was run. No prices, no client name
or contact, no other job.

## Where it lives

| Part | File |
|---|---|
| Table, guards, schema version | `supabase/migrations/20261224001000_crew_links.sql` (test: `supabase/tests/crew_links_test.sql`) |
| Rules (view, ticks, rooms, day log) | `src/lib/crewLink.ts` (test: `tests/crewLink.test.ts`) |
| Server route | `src/app/api/crew/route.ts`: `GET ?t=` the view, `POST { t, name, ids, checked }` ticks |
| Crew page | `src/app/w/page.tsx`, `src/components/crew/CrewLog.tsx` |
| Office panel | `src/components/crew/CrewLinksPanel.tsx`, above Install progress (Field › More › Install progress) |
| Office panel, iPhone/iPad | `ios/PinPlan/Progress/CrewLinksSection.swift` (Field › Install progress, as on the web, and Takeoff › Wiring sheets; same links, Copy link through `PrivateClipboard`, the day-by-day log from `PinPlanCore/CrewLinks.swift`, which mirrors `crewLog`) |

## Data

`crew_links`: `id` (the token, 20+ characters), `project_id`, `owner_id`, `label` (who it's for, office only),
`status` (`active` / `revoked`), `opened_at` / `last_opened_at` (set by the server only), `created_at`. The office
(not technicians) makes, lists and stops links for its own jobs through row-level security; the crew page never
touches the table: `/api/crew` reads and writes with the service role by token.

A tick is the device's own install progress (`docs/install-progress.md`): checked sets `roughed` ("Ran") through
`applyInstall` with the note `Employee log`; unchecking takes it back to `planned` with the note
`Employee log: unchecked`, and only when the last change was the link's own. A device the office or a technician took
further (installed, tested, verified) is never moved by the link. Optional (?) devices aren't shown. So the plan's
Progress layer, the counts and the as-built PDF show the crew's work like any other, on the web and the iPad.

"New": a device created after the link was made and not run yet is flagged in red, with a banner at the top.

## Keeping the time right

The apps sync a device row whole (last write wins). `markers_keep_crew_ticks` keeps a crew tick when an app saves an
install record with nothing newer than that tick (an office iPad that moved the pin before it pulled the tick), and
moves `updated_at` on so that device pulls it. A change made after the tick (a later status, verified, an office
reset) carries a newer history entry and goes through. That is why an office reset now leaves one `Reset` entry
(`resetState`, web and iPad) instead of clearing the record to null.

## Language

The crew page is team-facing, so unlike client links it is translated: an EN / RU switch at the top (it remembers the
choice on that phone). Northpin's built-in device names are translated; names, rooms and notes the office typed show
as typed (AI is off).

## Limits

- The server signs plan images for 12 hours; reload the page after that.
- A company whose subscription lapsed can open its links but not tick (`team_can_write`).
- Rate limits per IP and per link, in memory and across servers (`answer_rate_hit`).
- Up to 500 devices per tick request (a room or a floor).
