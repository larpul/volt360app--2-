# Base44 Setup Notes — Solar360

## What this app is

A prebuilt static Angular/Ionic SPA (Solar360 solar-sales CRM) served as flat
files from the repo root. There is **no Angular source code and no frontend build step** — the repo contains the compiled bundle (`main.js`, `vendor.js`,
`polyfills.js`, `runtime.js`, `styles.css`, lazy-loaded chunk files, `assets/`).

A small dependency-free Node.js backend (`server/uploads-server.js`) provides
the API: AI assistant chat, Google Solar roof scan, utility-bill analysis, and
file uploads. It uses only Node 22 built-ins (`http`, `fs`, `path`, global
`fetch`, `AbortController`) — no `npm install` needed.

## Architecture

| Service | Image | Role | Port |
|---------|-------|------|------|
| `web` | `nginx:alpine` | Serves static files from the repo; proxies `/api/` and `/uploads/` to the `api` service | 3000 → 80 |
| `api` | `node:22-slim` | Runs `server/uploads-server.js` | 4000 (internal) |

nginx is the single public origin. The SPA calls `/api/...` and `/uploads/...`
same-origin, so all traffic goes through port 3000.

## Key setup details

- **nginx runs as root** (`user root;` in `nginx.base44.main.conf`) because the
  sandbox checkout directory is `drwx------` (700). Without this, nginx workers
  (default `nginx` user) get 403 Forbidden. The custom main config is mounted at
  `/etc/nginx/nginx.conf`; the server block is in `nginx.base44.conf` at
  `/etc/nginx/conf.d/default.conf`.
- **SPA routing**: `try_files $uri $uri/ /index.html` in the nginx server block
  handles client-side Angular routes.
- **Uploads volume**: `uploads_data` Docker volume mounted at `/data/uploads`
  in the `api` service for file storage.
- **Secrets**: `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY` and `REGRID_API_TOKEN`
  are delivered via `/run/base44/app.env` (env_file). All are optional at boot —
  the app starts and the AI/solar/parcel features report "not configured"
  without them.
- **Regrid parcel layer**: `/api/regrid/parcels` proxies `app.regrid.com`
  server-side (the token never reaches the browser). Regrid rejects a lookup
  whose search area is over 386 sq mi, so both the server (`radius` clamp) and
  the map's `parcelRadius()` cap the radius at 16 km. The endpoint always
  answers `200` with a `message`, because the Angular client shows a generic
  "could not reach" for any non-2xx. When parcels come back the map draws a
  pin per parcel plus a scrollable "Regrid parcels in view" list (address,
  acreage, owner); tapping a row flies to the parcel and opens its record card
  with owner, parcel number, land use, zoning and year built. Coverage depends on the Regrid plan —
  the current token returns records only in Dallas County, TX (Regrid's free
  sandbox token is limited to a few counties), so Cincinnati / Hamilton County,
  OH and every other metro tested come back empty. The lookup is location-correct
  (it queries the map's own center), so Cincinnati parcels need a token whose
  plan covers Ohio — Regrid's Standard/Premium plans include nationwide US
  access.

  **Diagnostic logging** (added to trace exactly this): `regridParcelsNear()`
  prints `[regrid]` lines to the `api` container's stdout — a `lookup` line with
  host, endpoint, lat/lng/radius/limit and the token's presence/length (never the
  token itself), then `result` (parcel count), `empty result` (HTTP status,
  feature counts, response keys, any message/meta and a 300-char body snippet),
  `non-ok answer`, `token rejected`, `request failed` or `cache hit`. Read them
  with `docker compose -f docker-compose.base44.yml logs api | grep regrid`.
  A covered area answers `{"parcels":{"type":"FeatureCollection","features":[]}}`
  with **200** and zero features — that is Regrid saying "no records here", not a
  proxy fault. Measured with the current token: Dallas, Irving, Garland and
  Richardson (Dallas County, TX) return 50 parcels at `radius=400`;
  Cincinnati, Columbus, Cleveland, NYC, Chicago, Houston, Austin, Fort Worth,
  Denton and McKinney return 200 with empty FeatureCollections, and Cincinnati
  stays empty at the 16 km cap.

  On boot the api logs `[regrid] token loaded` with the token's presence, length,
  a SHA-256 fingerprint (first 12 hex chars — the token itself is never logged),
  its JWT expiry and whether it is a **sandbox** token (`cap` contains `sb`).
  Every `lookup` line repeats the same fingerprint, so after replacing
  `REGRID_API_TOKEN` the logs show at once whether the new token is the one in
  use. The token in place during this investigation was a sandbox token
  (`186b5b54ac5f`, expiring 2026-11-25) covering Dallas County, TX only.
  Cincinnati needs a token from a paid Regrid plan (Standard/Premium, nationwide
  US) at https://app.regrid.com/api/plans — no code change can add that coverage
  from a sandbox key. On an empty answer the API now returns a message saying the token may
  not cover the county, and the map shows that instead of a bare "no parcels" line.

## Verify it works

```bash
docker compose -f docker-compose.base44.yml up -d
curl -s http://localhost:3000/                    # → 200, index.html
curl -s http://localhost:3000/api/health          # → {"ok":true}
curl -s http://localhost:3000/api/solar/status    # → solar/ai configured flags
curl -s http://localhost:3000/api/regrid/status    # → {"configured":true} with a token
curl -s "http://localhost:3000/api/regrid/parcels?lat=32.7767&lng=-96.7970&radius=800"
                                                   # → parcel records in Dallas, TX
```

The app redirects to `/sign-in` (auth gate). The sign-in page should render
with the Volt360 sidebar and sign-in form.

## Editing

- Static files (`*.js`, `*.css`, `index.html`): edit directly; changes appear
  on page reload (no build step, no hot reload — call `reload_preview`).
- Replaced images (e.g. `assets/images/profile.png`) keep the same URL, so the
  nginx server block sends `Cache-Control: no-cache` for `.png/.jpg/.svg/.webp/.ico`
  and the avatar references carry a `?v=N` suffix. Bump that suffix when swapping
  an image so browsers pick up the new file immediately.
- Browsers heuristically cache `main.js` and `styles.css`, so an edited bundle
  can stay stale. `index.html` loads them with a `?v=N` suffix — bump `N` after
  changing `main.js` or `styles.css`. nginx also sends `Cache-Control: no-cache`
  for `.js`/`.css`/images, so reloading nginx (`exec web nginx -s reload`) after
  editing `nginx.base44.conf` applies the new headers.
- `server/uploads-server.js`: edit, then `docker compose -f
  docker-compose.base44.yml restart api` to pick up changes.
- The default landing route is `/dashboard`: the `''` route in the routing
  module (webpack module 809 in `main.js`) redirects there, and the
  verification page's continue action also lands on it. The sign-in page is
  still reachable at `/sign-in`, it is just no longer the entry point.
- `styles.css` forces every non-icon element to `font-size: 10pt !important`
  ("Global type size"), so a size written in a component's own stylesheet is
  ignored. Any element that must differ (e.g. the side menu's name and job title
  in `ion-header .brofile_box`, module 721 of `main.js`) needs its own
  `!important` size — higher specificity alone does not win.
- The bottom tab bar lives in the app shell, not in the pages: its markup is
  inside the `ion-app` template string (webpack module 721 in `main.js`, search
  for `app-tab-bar`), its navigation helpers (`tabGo`, `tabActive`,
  `showTabBar`) and the `Router` injection are in the same module's
  `AppComponent`, and its styles are at the end of `styles.css`
  (`.app-tab-bar`). Tabs: Dashboard → `/dashboard`, Follow ups → `/leads`,
  Map → `/home`, Settings → `/settings`. It is hidden on `/`, `/sign-in`,
  `/sign-up` and `/verification`, and from 992px up it is offset past the
  pinned side menu (`left: max(282px, calc(28% + 12px))`, matching
  ion-split-pane's side width plus the bar's own 12px inset). The bar is a
  floating dark pill (`#1e1c25`) inset 12px from the edges; the active tab is a
  white pill showing its icon and label, inactive tabs show icons only.
- The map pin sheet (the "active sheet") is the markup inside the `spots_slider`
  block of the home template (`src/app/home/home.page.html`, module 3853 in
  `src_app_home_home_module_ts.js`), with its styles in the same file's module
  1020 string. Tapping a house pin opens it and shows the status (badge and
  pill), the homeowner (`ownerName`, falling back to `customerName`), the
  address, and the phone/email as `tel:` / `mailto:` links. Contact details live
  on `HOUSE_SAMPLES` in `main.js` (module `./src/app/inquiry-store.ts`) and are
  copied into each note by the home page and `seedSnapshot`. Below the contact
  rows the sheet shows a `sheet_concerns_block` with two filter-panel-style
  controls: a **Status** grid (the 14 `statusTiles`, each calling
  `setInquiryStatus(tile.name)`, with the pin's current status outlined) and a
  **Potential concerns** row of `concern_item` cards (icon + checkbox, the same
  `concernsOptions` as the Filters panel) toggled per pin by
  `togglePinConcern` / `isPinConcernSelected`. Their styles are scoped to
  `.sheet_concerns_block` in the module 1020 stylesheet.
  The green **Arrived** button is the check-in: `checkIn()` stamps
  `checkInLat`/`checkInLng` (the device's position, or the house pin marked
  `checkInApprox` when geolocation is denied) and starts the visit timer. While
  checked in the sheet shows the 14 status chips (`setInquiryStatus`), a notes
  textarea with **Save note** (`saveVisitNote`) and **Disposition**
  (`disposition()`), which ends the visit through `checkOut()` - timer stops,
  `visitMinutes` accumulates, one entry is pushed to the note's `visits` array
  and a row to `history`, and the visit is written to the persistent VisitLog.
  `visits` and `history` seed the sheet's "Site visits" and "Property history"
  lists (newest first). The sheet scrolls inside a 74vh max height
  (`.install_notes.note_card` keeps `overflow-y: auto` so the history stays
  reachable) and docks above the floating tab bar
  (`bottom: calc(76px + env(safe-area-inset-bottom))` on `.spots_slider.active`)
  - the page lives in its own stacking context, so a higher `z-index` inside it
  can never beat the shell's tab bar; offset the sheet instead.
- The Home map's status legend lives in `src_app_home_home_module_ts.js`
  (search `pin_legend_dock`): a vertical card pinned to the map's left side
  (`top: 148px; left: 12px`, pushed past the side menu from 992px up) instead
  of a bottom footer, and it slides out of view while the spot slider is open.
- `index.html` itself is served with `Cache-Control: no-cache` (the SPA fallback
  location), because a cached shell keeps requesting stale `?v=N` bundles and
  makes the preview look out of date.
- The prospect statuses are one shared list: `STATUS_TILES` in `main.js`
  (webpack module `./src/app/inquiry-store.ts`, exported next to
  `PIPELINE_STAGES`). It holds the 14 canvassing dispositions (Not answered …
  Reschedule) with a `colour` (map pin / filter-tile palette id: `gray`, `red`,
  `yellow`, `violet`, `blue`, `green`) and the matching hex `swatch`. The Home
  map's filter panel and pin legend (`src_app_home_home_module_ts.js`), and the
  Dashboard's Status overview / Install progress cards
  (`src_app_dashboard_dashboard_module_ts.js`) all read it, so adding a status
  means editing that one array plus the tile/pin CSS if a new colour id is
  needed. `HOUSE_SAMPLES` in the same module carries the seeded houses' status
  and colour and must use names from that list. The map legend lists only the
  statuses some pin currently carries.
- The Sales pipeline page (`src_app_leads_leads_module_ts.js`) opens with an
  **Activity overview** card: knocks, average knocks per day and conversion
  rate. Every prospect carries one disposition, so the status summary adds up
  to the knock total (`buildActivity()` counts the snapshot notes by
  `STATUS_TILES` name). `CONVERTED_STATUSES` (`Appt set`, `Sat (sale)`) is what
  the conversion rate counts over, and the daily average divides by `WEEK_DAYS`
  (7).
- The **Knocks counter** sits at the top of the same page (search `knock_card`
  for the markup, `buildKnock()` for the numbers). It is a door-knock session,
  not a disposition roll-up: `KNOCK_OUTCOMES` holds the six outcomes (No answer,
  Not interested, Interested / qualified lead, Follow-up requested, Appointment
  booked, Do not knock again) with `contacted` / `lead` / `appointment` flags,
  and a knock is one logged attempt. The knock counts the attempt, a contact
  counts the conversation, and leads and appointments come from the outcome
  picked - so `contactRate` is contacts over knocks, never knocks over doors.
  **Add knock** opens the `sheet === 'knock'` sheet and `saveKnock()` appends to
  the session through `KnockLog` (below). The card lists the five newest
  entries with their time, preferring the entry's own `label` (the status a map
  check-in recorded) over the outcome's generic name.
- The session itself is the shared `KnockLog` in `main.js` (webpack module
  `./src/app/inquiry-store.ts`, exported next to `VisitLog`), because two pages
  write to it: the Follow-ups counter and the Home map's check-in. It keeps
  `{date, entries}` in localStorage under `solar360_knocks` (each entry
  `{id, outcome, at, label?, posted?}`, reset when `knockDayKey()` changes -
  no history is kept) plus the device's rep name under `solar360_rep_name`.
  `add(outcome, label)` logs a knock and posts it, `setOutcome(id, outcome,
  label)` rewrites one entry in place, `post()` sends `{id, rep, outcome, at}`
  to `/api/knocks` once the rep name is set (an `knockPosting` map stops the
  same entry being posted twice) and marks it `posted`, and `sync()` posts
  everything still unposted. Re-posting an id updates that knock server-side
  instead of appending a second one.
- A **map check-in is a knock**: `checkIn()` (the sheet's green **Arrived**
  button) calls `KnockLog.add(knockOutcomeFor(note.status), note.status)` and
  keeps the entry's id on the note as `knockId`; `checkOut()` (run by
  **Disposition**) then calls `KnockLog.setOutcome(...)` with the status the
  visit ended on, so one door is counted once and its outcome follows the
  disposition. `KNOCK_OUTCOME_BY_STATUS` in `src_app_home_home_module_ts.js`
  maps the 14 prospect statuses onto the knock outcomes (Appt set / Sat (sale)
  → `appointment`, Follow up / Reschedule / Sat (follow up) → `follow_up`,
  Not answered / DNS → `no_answer`, the rest → `not_interested`).
- The page's card titles (`.card_head` in `src_app_leads_leads_module_ts.js`)
  override the global orange `.card_head` bar from `styles.css`: transparent
  background, dark ink, no side padding, and the count pill stacked under the
  title on its own line, so the titles read on the white card.
- The **Team leaderboard** card on the same page ranks every rep's knocks over
  the last 7 days. Knocks are shared through the backend:
  `GET /api/knocks` returns `{days, reps: [{name, knocks}], total}` and
  `POST /api/knocks` with `{rep, outcome, at}` logs one knock and answers with
  the refreshed board (`server/uploads-server.js`, `knockLeaderboard()`, entries
  in `knocks.json` next to `card.json`, pruned after 70 days). The rep's name is
  per device in localStorage under `solar360_rep_name` (set through the
  `sheet === 'rep'` sheet, **Set your name to join** / **Change**), so each
  phone posts under its own name and the board ranks the whole team.
  `syncKnocks()` posts every session entry not yet marked `posted` (a knock
  logged before a name was set counts once the rep joins) and then reloads the
  board; the row matching the device's name carries `lb_you` for the highlight.
  Without a reachable API the card shows its own "could not load" note and the
  local knocks counter keeps working.
- The page's bottom sheets (`.lead_sheet`: qualification, consultation, activity,
  knock) dock above the floating tab bar at
  `bottom: calc(76px + env(safe-area-inset-bottom))` with 12px side insets -
  docked at `bottom: 0` the tab bar covered their Cancel/Save row and nothing
  could be tapped. The floating assistant buttons (`solar360-assist.js`,
  `.assist_dock` in `styles.css`) are hidden while one of these sheets is open
  (`body:has(.sheet_backdrop)`), because the chat bubble sat on top of the Save
  button and swallowed the tap.
- **Activity notifications** (email + in-app bell) cover every notable event: a
  QR card scan, a card share, a callback request, a meeting booking, a door-knock,
  a new lead saved, and a status/pipeline-stage change. The store is
  `server/notifications.js` writing `notifications.json` next to `card.json`; it
  calls `email.sendActivityEmail` (Resend, same `RESEND_API_KEY` / `NOTIFICATION_EMAIL`
  as bookings) unless an event passes `{email:false}` — only the booking handler
  does, because it already sends its own booking email and just records the
  in-app entry. Backend endpoints: `GET /api/notifications` (`{items, unread}`),
  `POST /api/notifications` (create — used by the app for lead/status events the
  client sees), `POST /api/notifications/read-all` (the bell marks everything
  read on open). Server-side events (scan/share/callback/booking/knock) call
  `notifications.add(...)` directly inside `server/uploads-server.js`; client-side
  events (new lead, status/stage change) call `window.solar360Notify(type, title,
  message, meta)` defined in `solar360-assist.js`, which POSTs the same endpoint.
  The in-app bell is the existing `assist_fab_bell` in `solar360-assist.js`; its
  panel now merges backend "Activity" items (icon per type) with the "Assistant"
  chat messages, the badge sums both unread counts, and it polls
  `GET /api/notifications` every 30s. `window.solar360Notify` is wired into the
  home module's `saveInquiry` (a first save = new lead), `setInquiryStatus` and
  `setInquiryStage`, and the leads module's `setStage`. Email alerts only fire
  when `RESEND_API_KEY` and `NOTIFICATION_EMAIL` are set; without them the in-app
  bell still works.


## Solar scan page (Google Detected Arrays)

The solar scan page (`src_app_solar-scan_solar-scan_module_ts.js`) scans every
prospect on the map for existing solar panels. The backend
`server/uploads-server.js` (`roofScan` → `solarRoofData`) now requests
`additionalInsights=DETECTED_ARRAYS` from the Google Solar API
`buildingInsights:findClosest` endpoint. Google's **Detected Arrays** feature
reports `detectedArrays.detectionStatus` directly:
`DETECTION_STATUS_ARRAYS_DETECTED` (panels found — includes array count and
polygon GeoJSON), `DETECTION_STATUS_NO_ARRAYS_DETECTED` (no panels), or
`DETECTION_STATUS_DATA_UNAVAILABLE` (Google hasn't analysed that roof). This is
the **primary** `hasSolar` signal. The Gemini AI satellite-image check
(`aiPanelCheck`) is a **fallback** used only when the detection status is
unavailable. The scan page shows "Detected by Google roof data" or "Confirmed by
Google roof data" next to each result.

### Address search + area scan

The scan page has a **search bar** where the user enters an address and picks a
radius (1/4, 1/2, or 1 mile). Searching geocodes the address server-side
(`/api/solar/geocode`), then scans every unique building in that radius with
Google's roof data (`/api/solar/scan-area`). The backend `scanArea()` function
generates a ~25-point grid within the radius, calls `solarRoofData` for each
point (concurrency 5), and deduplicates by building centre coordinates (rounded
to ~1m). Results are sorted with solar houses first and shown as a list with
their detection verdict, roof stats, and a "Show on map" button that opens the
existing satellite neighbourhood map centred on the building. Area scan results
also appear as orange (solar) or grey markers on that map.

### Project Sunroof-style solar potential analysis

Each scanned house (both map houses and area-scan results) has a **Solar
potential** button that opens an analysis sheet modelled on Google's Project
Sunroof. The `computeAnalysis()` method in the component derives the full
breakdown from the Google Solar API roof data already returned by the scan:

- **System size** (kW) and recommended panel count from `capacityKw` / `maxPanels`
- **Annual energy production** = systemKw × sunHours × 0.85 performance ratio
- **System cost** at $3,500/kW installed average
- **Federal tax credit** (30% of system cost)
- **Net cost** after the tax credit
- **Annual electricity savings** at $0.15/kWh
- **20-year net savings** with 3% annual electricity rate escalation
- **Payback period** = net cost ÷ annual savings
- **CO₂ offset** at 0.000709 metric tons per kWh, plus a trees-planted equivalent

The sheet opens via `openAnalysis(row)` for map houses and
`openAreaAnalysis(building)` for area-scan results; both call `computeAnalysis`
with the roof data and verdict, and close via `closeAnalysis()`. The sheet CSS
uses `.analysis_sheet` / `.summary_grid` / `.analysis_section` / `.metric_row`
classes scoped to the solar scan module.

## Mass texting (Referrals page)

The Referrals page's **Text all** button opens a sheet that lists every customer
and every referral contact in one place. A referral's single `contact` field is
used as its phone number when it looks like one; otherwise the rep types a
number in the row (it is saved back onto that customer) and the row picks itself.
Write the message and tap **Send text**.

`POST /api/sms/send` (with `{message, recipients:[{name, phone}]}`) sends one text
per number through Twilio in `server/sms.js` — Node's built-in `fetch`, no npm
install. Numbers are de-duplicated, normalized to E.164, and capped at 200 per
blast; the answer reports each recipient so the sheet can say what failed.
`GET /api/sms/status` tells the page whether Twilio is connected. A sent blast is
recorded in the activity bell as `sms_blast` (no second email).

Twilio is optional at boot: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and either
`TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID` arrive through
`/run/base44/app.env`. Without them `/api/sms/send` answers `not_configured`
with a message the sheet shows, and the sheet's **Open in Messages app** link
hands the same numbers and message to the phone's own Messages app instead. US
numbers also need A2P 10DLC brand + campaign registration in Twilio before
messages to US mobiles are delivered.

## Vercel Card Activity backend

`api/card-api.js` is a Node Vercel Function using `@neondatabase/serverless`
(the root `package.json` / npm lockfile). The Vercel rewrites route `/api/card`
and its child paths to that function before the static SPA fallback. No build
script is needed. `DATABASE_URL` is injected by the Neon integration. Tables
and indexes initialize transactionally with an advisory lock on the first
request. Do not replace this with JSON files or temporary filesystem storage.
The older Docker backend remains independent and unchanged.

Card ownership is per browser, not the demo Angular sign-in: first successful
save issues a random, HttpOnly, Secure, SameSite=Strict `__Host-` cookie; only
its SHA-256 hash is stored in Postgres. The cookie is never included in public
QR links or card responses. Editing, history and CSV use this cookie. Clearing
cookies loses owner access; there is no account recovery or cross-device login
in this implementation. Never allow a public card ID to authorize edits/history.

Open `/home` (Map), then **Digital Business Card**, fill the form and choose
**Save & Generate QR**. A locally saved card prefills the form but must be saved
again and the new QR shared to enable tracking. Old snapshot QR links do not
become trackable retroactively. `/analytics` displays setup guidance until this
browser owns a saved card. Visitors can read the public card and post scan,
share or callback events; histories are isolated by owner. Rate limits bound
writes per network/card/minute; CSV cells neutralize spreadsheet formulas.
Preview and production records are namespaced separately, even if they share
a database. Only public contact fields and submitted visitor details, user
agent and Vercel-derived approximate location are persisted, not raw IPs.

This change connects card tracking only: file/photo upload hosting, bookings,
notifications, email and Google Sheets still require their separate backend
services/configuration. The API returns JSON errors for unsupported card routes
rather than falsely confirming those operations. Run `npm ci` for dependencies
and `node --check api/card-api.js` for syntax; exercise save -> public card ->
callback -> activity -> CSV in a deployment with DATABASE_URL to verify runtime.

## Vercel repository-backend adapter

`api/backend.js` now handles non-card `/api/*` and `/uploads/*` paths before
SPA fallback. It imports the stateless handlers and bill analyzer from the
existing Docker server; importing that module must not create directories or
start a listener on Vercel. Direct `node server/uploads-server.js` still runs
the original Docker service.

`server/backend-store.js` uses the existing Neon `DATABASE_URL` for durable
knocks, notifications and small uploads; no Docker disk or `/tmp` persistence
is used. Its tables and quotas are separate from the existing card tables,
with the same preview/production namespace separation. The health endpoint
initializes/verifies the database and answers JSON, including a JSON 503 on
failure. Run `node --test tests/*.test.js` for focused checks.

Important deployment boundaries:

- This does not add real account authentication. The compiled SPA's sign-in
  is a demo. Knocks and activity are isolated to the existing HttpOnly browser
  owner cookie, rather than exposing a shared team's records publicly. Clearing
  cookies loses access; cross-device/team sharing requires verified team auth.
- Uploaded card images are public to anyone with their random URL so a shared
  card can display its photo. PDFs and bill-analysis uploads (including bill
  images) are owner-only. Uploads are limited to 3 MiB per file and about 24 MiB
  of binary content per browser. Larger storage needs a dedicated object store.
- Gemini chat/bill reading, Google Solar and Regrid reuse their existing
  optional environment variables. Without keys they report not configured.
  Requests have network-based limits; paid-service requests are capped at five
  per minute. These limits are abuse mitigation, not team authorization.
- Calendar reads, SMS sending, outbound activity email, and Google Sheets links
  are deliberately not exposed by the public Vercel adapter without real team
  authentication. The Docker service's integrations remain unchanged.
- Public card booking requests now persist as owner-scoped card activity via
  `/api/card/book/:id`; they do not create a Calendar event or send confirmation
  email. This is a booking request, not confirmation of an available slot.
- The adapter does not migrate historical files or JSON records out of a Docker
  volume, or sync the frontend's local-only CRM prospect store to Postgres.
