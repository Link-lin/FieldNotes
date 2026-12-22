# Field Notes

A private, collaborative trip planner built around the cadence of real travel: a globe holding every trip on your calendar, and a focused workspace for each journey with a day-by-day timeline, theme-matched street and coastal maps, booking triage, packing lists, budgets, and an optional AI trip planner.

For full product scope, see [PRD.md](PRD.md). For system architecture and API design, see [docs/design/technical-design.md](docs/design/technical-design.md).

## Visual tour

![A tour of Field Notes: the globe of trips, the day under way, running 30 minutes late, ideas that fit the open time, a planned day and its bookings](docs/images/tour.gif)

These screenshots show seeded demo trips (fictional data) rendered in the default **Instrument** theme across desktop and phone.

**Every trip on one globe.** Your dashboard lists the trips you own or were invited to chronologically alongside an interactive globe of destinations. The trip list stays fast and usable even without the globe.

![The dashboard: a globe of trips, the trip under way with its sky, and the trip list](docs/images/dashboard.png)

**The day you are having.** While you travel, the trip opens on today: what is next, when to leave, and one tap for running late, skipping something or doing something else. It says which of your plans the rain will fall on, and which day would be drier. It works without internet and sends your changes when you are back online.

![Today in Kauaʻi: dinner is next, in 2 h 39 min, with when to leave, the day's buttons and a map](docs/images/today.png)

**A day at a time.** Each itinerary splits cleanly into days with its own map of stops, boarding-pass cards for flights, clear distinctions between planned estimates and confirmed quotes, and attribution badges on AI-drafted suggestions.

![A trip day: a flight, a rental car, a check-in and dinner on a timeline, with the day's stops on a map](docs/images/trip.png)

| | |
|---|---|
| ![The bookings view: what is due now and what is coming up](docs/images/bookings.png)<br>**Bookings.** Open reservations grouped by book-by urgency with inline confirmation capture. | ![The Share panel: invite by email or by link, and choose what the person can do](docs/images/share.png)<br>**Share by role.** Viewers read, editors update itineraries, and owners manage the trip and collaborators. |
| ![Today on a phone, and the same card asking how late you are](docs/images/phone.png)<br>**On a phone.** Every workspace adapts cleanly into a single-column layout. | |

Want to explore right away with populated data? Sign in locally and load the six seeded test trips (details under [Seeded test trips](#seeded-test-trips)):

```sh
npm install && cp .env.example .env.local   # fill in core values from Setup below
npm run dev                                 # open http://localhost:3000 and sign in once
npm run db:seed:hawaii                      # in another terminal: seeds six sample trips
```

The seed script is strictly a development helper and refuses to run in production.

## What you can do with it

- **Atlas dashboard & template reuse.** See what is on now in the trip you are on, find upcoming and past trips, resume an unfinished AI trip draft from the dashboard, review yearly recorded spending across trips, or reuse non-flight stops and ideas from an existing trip into a fresh itinerary.
- **Four-tab trip workspace.** Switch smoothly between **Itinerary**, **Bookings**, **Ideas**, and **Prep**:
  - *Itinerary:* Add events inline with natural shorthand (times, durations, prices), set per-day headlines and notes, track continuing hotel stays across nights, review automated schedule and drive-time sanity checks, nudge timings by ±30 minutes or move stops between days with Undo, export an `.ics` calendar file, or print clean monochrome sheets.
  - *The live day:* A trip under way opens on today, with the sky at your destination, what is on or next, and when to leave. **Running late** shows what moves and what stays before anything changes; **Skip**, **Done** and **Something else** (ideas that fit the open time) take one or two taps. **Swap with another day** trades two days after showing what moves and what stays, **Show to a driver** puts an address on the whole screen, and when the trip is over the card tells how it went. The Ask bar understands "running 30 min late" or "skip the museum" without AI. Press `⌘K` (`Ctrl+K`) to jump anywhere or `j`/`k` to step along the timeline.
  - *Opening hours:* With place lookup set up, the plan is checked against the hours OpenStreetMap lists for each meal and activity, on the row, in the checks, before running late or swapping days, and in the event view. It says what is *listed*, and nothing when it does not know.
  - *Bookings:* Filter open booking tasks by flights, stays, or activities; bulk-clear past-due reminders or review AI drafts in one pass; and mark items booked inline with price, reference code, and optional paid spend.
  - *Ideas:* Collect unscheduled spots by pasting venue or map links, vote collaboratively with stars (**Top starred** sorting), spot suggested ideas in empty itinerary windows, and add ideas straight to a day.
  - *Prep:* Organize packing gear and pre-trip chores by category with live progress tracking.
- **Budgets, multi-currency comparisons & shared spend.** Track unverified planned estimates separately from confirmed booking quotes, log actual paid amounts per event or as standalone trip expenses with **"Paid by"** collaborator attribution, keep exact per-currency totals, and configure per-trip display exchange rates (manually or via privacy-safe ISO currency lookups).
- **Theme-styled vector maps & offline coast fallback.** Inspect days on lazy-loaded MapLibre vector basemaps tailored to each theme, toggle server-cached driving or walking street routes, trace great-circle regional flight arcs, inspect single-day stops on a stepped path strip, or adjust venue coordinates with an interactive pin picker. When tiles are offline or disabled, maps fall back to bundled coastlines and country outlines automatically (with optional Google Maps Embed support).
- **AI Planner, confirmation imports & optional Gmail sync.** Start from the split-pane `/trips/new` workspace or open the docked assistant inside any trip. Runs continue safely in the background with live tool-status pills, reconnectable streams, cancellation, Undo for small edits, and grouped review drawers for structured changes. Attach confirmation PDFs or paste booking text in memory (never saved as binary files), or connect opt-in read-only Gmail access in `/settings` so the planner can draft bookings with verification tags, confirmation links, and strict safety checks.
- **Three visual themes.** Switch per account in `/settings` between **Instrument** (the default: cool white cards, black type, one orange accent), **Paper** (warm daylight editorial folio), and **Archipelago** (sunlit coastal sage & sand).
- **Works without internet.** Trips under way or starting within two weeks are saved to the device ahead of time, with the map around their stops. Skip, move, add, tick off and log expenses with no signal; changes are kept on the device and sent once, in order, when it is back. If someone else changed the same thing, the app asks. Install it to the Home Screen on a phone: browsers may clear saved data of sites that are not used for a while. Needs HTTPS (or `localhost`) and a production build.
- **Private sharing.** Invite collaborators by email or single-use shareable link as `viewer`, `editor`, or `owner`, and hand over ownership safely before deleting an account. Signing out removes everything saved on the device.

## Setup

### Requirements

- Node.js 22 or newer (`engines.node >= 22` in `package.json`) and npm.
- PostgreSQL 16 or 17 is optional for local development: `npm run dev` manages a local embedded PostgreSQL instance automatically.

### Local development

```sh
npm install
cp .env.example .env.local      # fill in the core values below
npm run dev                     # starts local DB if needed, migrates, runs http://localhost:3000
```

`npm run dev` boots embedded PostgreSQL on port `5433` (storing data in `.pgdata/`), runs pending SQL migrations, and starts Next.js. Pressing `Ctrl+C` shuts down both cleanly. If `DATABASE_URL` points elsewhere or port `5433` is already serving PostgreSQL, `npm run dev` reuses that database without touching its lifecycle. Standalone scripts (`npm run db:start`, `npm run db:migrate`, `npm run dev:app`) remain available.

### Environment variables

All variables are documented in [.env.example](.env.example). Never commit `.env.local` or `.env`.

**Core (required locally and in production):**
- `DATABASE_URL`: PostgreSQL connection string (defaults locally to embedded port `5433`; optional `MIGRATION_DATABASE_URL` runs schema migrations under a higher-privilege role).
- `APP_ORIGIN`: Canonical origin (`http://localhost:3000` locally, your `https://` origin in production). Every state-changing request checks this origin, and Auth.js uses it for callbacks unless `AUTH_URL` is set.
- `AUTH_SECRET`: Session signing secret (generate via `npx auth secret` or `openssl rand -base64 33`).
- `AUTH_GOOGLE_ID` & `AUTH_GOOGLE_SECRET`: Google OAuth Web client credentials with `<APP_ORIGIN>/api/auth/callback/google` registered as an authorized redirect URI.
- `TRIP_OWNER_EMAILS`: Comma-separated Google emails allowed to create trips (required in production; matches Gmail dots, `+tags`, and `googlemail.com`).

**Maps, routing & exchange rates (all optional):**
- `GEOAPIFY_API_KEY`: Enables forward geocoding in **Find place on map**, automatic pinning for new events without coordinates, listed opening hours, and Geoapify street routing. What leaves the server: for a pin, the place name and the destination; for hours, the place name and the event's pin, then the id of the place found; for routes, coordinates.
- `ROUTING_BASE_URL`: Custom OSRM base URL when `GEOAPIFY_API_KEY` is unset (defaults to public car/foot OSRM endpoints under 1 req/s pacing; set to `"off"` to disable routing). `POST /api/routes/legs` rounds coordinates to 4 decimals (`~11 m`), skips tiny/long hops, and caches responses in memory (`24h` success / `30s` failure) without sending trip or user metadata.
- `WEATHER_BASE_URL`: Open-Meteo server for trip weather (defaults to `https://api.open-meteo.com`, which needs no key; set to `"off"` to show none). The server asks, sending only coordinates rounded to 2 decimals (`~1 km`), and keeps answers in memory for an hour.
- `GOOGLE_MAPS_EMBED_API_KEY`: Enables the Google Map iframe inside event panels and **Road route** mode on day tabs. Restrict the key in Google Cloud Console to **Maps Embed API** and your site origin; the iframe only loads when requested.
- `VECTOR_TILE_URL` & `VECTOR_GLYPHS_URL` (plus `NEXT_PUBLIC_VECTOR_*` fallbacks): Custom OpenMapTiles TileJSON and glyph font URLs (defaulting to OpenFreeMap). Tile requests omit cookies/credentials and send zero trip data.
- `FX_RATES_URL`: Custom exchange-rate upstream base URL (defaults to Frankfurter with `open.er-api.com` fallback, 1 req/s pacing, and a 1h cache; `"off"` disables external refreshes). Only 3-letter ISO 4217 currency codes leave the server.

**AI Planner & Gmail sync (optional):**
- `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_API_MODE`: Connect any OpenAI-compatible endpoint (for example `CLIProxyAPI` at `http://127.0.0.1:8317/v1`, or `http://host.docker.internal:8317/v1` from Docker). Leave `AI_BASE_URL` blank to disable AI features cleanly. `AI_MODEL` defaults to `gpt-5.4`; `AI_API_MODE` defaults to `responses` (`${AI_BASE_URL}/responses`) and also supports `chat` (`${AI_BASE_URL}/chat/completions`).
- `TOKEN_ENCRYPTION_KEY`: Dedicated secret for AES-256-GCM encryption of stored Gmail OAuth tokens (falls back to HKDF-SHA256 derived from `AUTH_SECRET`).

**Email invitations, booking reminders & extra sign-in providers (optional):**
- `SMTP_URL` & `MAIL_FROM`: Enable Share invitations to send email directly (instead of copy-only links) and unlock opt-in booking-due reminder digests in `/settings`. Example `SMTP_URL`: `smtps://user:password@smtp.example.com:465` (URL-encode special password characters; Mailpit `smtp://localhost:1025` works for local testing). Emails contain minimal trip/item titles and links—never confirmation codes, notes, or prices.
- `REMINDER_CRON_SECRET`: Bearer token authorizing `POST /api/internal/reminders/run` for daily reminder sweeps (`openssl rand -base64 32`).
- `AUTH_APPLE_ID`, `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_PRIVATE_KEY`: Enable **Continue with Apple** (requires all four).
- `AUTH_WECHAT_ID`, `AUTH_WECHAT_SECRET`, `AUTH_WECHAT_PLATFORM`: Enable **Continue with WeChat** (`OfficialAccount` default or `WebsiteApp`).

## Gmail sync, Apple & WeChat setup

### Gmail booking sync

Regular sign-in requests only basic profile scopes (`openid email profile`). Accounts can optionally connect read-only `gmail.readonly` access inside `/settings` (**Gmail bookings → Connect Gmail**) to scan confirmations during AI Planner runs. Tokens are encrypted at rest and raw emails are never persisted.

To enable in Google Cloud Console (~2 minutes, reusing your existing Google OAuth client):
1. Enable the **Gmail API** under **APIs & Services → Library**.
2. Add `<APP_ORIGIN>/api/integrations/gmail/callback` to **Authorized redirect URIs** (`http://localhost:3000/api/integrations/gmail/callback` locally).
3. Under **OAuth consent screen → Audience / Test users**, list each Gmail account that will use sync. Keeping the app in **Testing** mode avoids Google's restricted-scope verification audit; Field Notes automatically surfaces expired 7-day tokens with a one-click **Reconnect Gmail** prompt.

### Signing in with Apple

Collaborators without Google can sign in via Apple to join trips shared **by link** (or by email if they share their real address rather than Hide My Email). Connecting Google later in `/settings` unlocks email invitations and trip ownership. Requires an Apple Developer membership and a public `https://` origin (`APP_ORIGIN` pointing at a reverse proxy or tunnel such as ngrok when testing builds locally):

1. Register an **App ID** with **Sign in with Apple** enabled.
2. Register a **Services ID** (`AUTH_APPLE_ID`) linked to that App ID, adding your hostname under **Domains and Subdomains** and `<APP_ORIGIN>/api/auth/callback/apple` under **Return URLs**.
3. Create a **Sign in with Apple** key (`AUTH_APPLE_KEY_ID`) for that App ID, download the `.p8` file, and set `AUTH_APPLE_PRIVATE_KEY` on a single line with `\n` escapes alongside your **Team ID** (`AUTH_APPLE_TEAM_ID`).

### Signing in with WeChat

WeChat sign-in admits invitees joining **by link** (`viewer`, `editor`, or `owner`) without exposing any email or avatar. Set the web authorization domain in WeChat to your hostname and register `<APP_ORIGIN>/api/auth/callback/wechat`:
- Use a [WeChat public-platform sandbox test account](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login) with `AUTH_WECHAT_PLATFORM=OfficialAccount` for small private circles (invitees follow the sandbox QR code and open the link inside WeChat).
- Use `AUTH_WECHAT_PLATFORM=WebsiteApp` if you hold a verified WeChat Open Platform website app for desktop QR sign-in.

## Self-hosting with Docker

Field Notes includes a standalone container setup (`Dockerfile`, `docker-compose.yml`, `docker/Caddyfile`) with PostgreSQL 17 and optional automatic HTTPS:

```sh
git clone https://github.com/Link-lin/FieldNotes.git && cd FieldNotes
cp docker.env.example .env     # fill in secrets, origin, and optional integrations
docker compose up -d           # builds app, starts db, applies migrations, serves 127.0.0.1:3000
```

- **Automatic HTTPS:** Point DNS ports 80/443 at the host, set `APP_ORIGIN=https://<domain>` and `APP_DOMAIN=<domain>` in `.env`, then launch `docker compose --profile https up -d`.
- **Custom reverse proxy:** Forward HTTPS traffic to `127.0.0.1:3000` (or `APP_PORT`) with `APP_ORIGIN` matching your public origin.
- **Daily booking reminders:** Configure `SMTP_URL`, `MAIL_FROM`, and `REMINDER_CRON_SECRET`, then run a host cron calling either:
  - `curl -fsS -X POST -H "Authorization: Bearer $REMINDER_CRON_SECRET" https://<APP_DOMAIN>/api/internal/reminders/run`
  - `docker compose exec -T app npm run reminders:send`

| Task | Command |
| --- | --- |
| Update & migrate | `git pull && docker compose up -d --build` |
| Stream app logs | `docker compose logs -f app` |
| Stop containers | `docker compose down` (database persists in `db-data`) |
| Back up database | `docker compose exec -T db pg_dump -U fieldnotes fieldnotes \| gzip > fieldnotes-$(date +%F).sql.gz` |

To restore a backup into a fresh volume (destroying current DB state): run `docker compose down`, `docker volume rm fieldnotes_db-data`, `docker compose up -d db`, `gunzip -c fieldnotes-….sql.gz | docker compose exec -T db psql -U fieldnotes fieldnotes`, then `docker compose up -d`.

## Checks, test trips & data scripts

```sh
npm run format        # format JS/TS with Prettier (120 cols); format:check only checks
npm run lint          # ESLint across the repository
npm run typecheck     # strict TypeScript check (tsc --noEmit)
npm test              # full unit + embedded PostgreSQL integration suites
npm run test:unit     # unit tests only
npm run test:db       # embedded PostgreSQL DB tests only
npm run build         # production Next.js build (use BUILD_STANDALONE=1 for standalone output)
```

### Seeded test trips

After signing in once locally with `npm run dev` running, `npm run db:seed:hawaii` (or `npm run db:seed:hawaii -- you@example.com`) populates six idempotent sample trips without affecting your own trips:
- **Hawaii test trip** (32 events starting 3 weeks from today): exercises every event category, time zones, multiple currencies and a budget, flights across every readiness state, manual & shortened map links, urgent/upcoming/undated bookings, reviewed vs unverified AI drafts, collaboration links across roles/states, and a trip cover.
- **Kyoto long weekend:** past over-budget trip shared with you as a read-only **viewer**.
- **Osaka street food** & **Seoul weekend:** small shared trips where you are an **editor** and **co-owner** respectively.
- **Lisbon & Porto:** distant future empty co-owned trip (useful when testing account transfer/deletion).
- **Kauaʻi long weekend:** active today (`yesterday`–`tomorrow`), opening straight to the **Today** focus view with next-stop cards, copyable hotel confirmation refs, Gmail link formatting, and free-window idea suggestions.

Booking-due urgency dates compute relative to today, so re-running the seed refreshes overdue and due-today states.

### Usage metrics & geographic data

- `npm run pilot:report`: Reads `DATABASE_URL` from `.env.local` and summarizes privacy-safe daily tallies stored in `usage_counts` (no account or trip content).
- `npm run data:build`: Refreshes bundled cities and airport lists under `src/data/` from Natural Earth and OurAirports (requires network; see `src/data/SOURCES.md`).

## Repository structure

```text
src/
  app/                  Next.js App Router pages, thin API route handlers, app icons
  features/             Feature screens & nested subcomponents:
    auth/SignInCard/            Google, Apple, and WeChat sign-in screen
    dashboard/Dashboard/        Hero, DraftResumeCard, TripList, RecordedSpending, Globe canvas
    invitations/InvitePage/     Invite link landing & acceptance flow
    settings/SettingsPage/      ThemePicker, GmailSection, RemindersSection, Sign-in methods, account deletion
    trips/TripPage/             Title row, tabs, DayStrip, Timeline, SidePlace, MapPanel (with shared MapChrome), CostsSection, BookingList, IdeasView, PrepView, SwapDays, ShareDialog, AskBar, CommandPalette, Proposal drawers
    trips/EventPanel/           Event editor, flights, place/pin picker, vector/Google mini-maps
    trips/NewTripWorkspace/     Split trip creation form, live preview, proposed itinerary & AI dock
    trips/AiChatPanel/          Shared SSE streaming chat panel & booking upload parser UI
    trips/TripDetails/          Trip details & cover upload panel
  components/
    ui/                 Reusable controls (Button, Field, SidePanel, Modal, MoneyInput, TimeZoneSelect, DestinationInput, Toast, SegmentedControl, ...)
    layout/             AppShell, AppHeader, AccountMenu, ThemeProvider, PageMessage
  styles/               Cascade-layered CSS tokens (3 themes), base defaults, utilities, motion
  lib/                  Client utilities (API wrapper, formatting, DOM/focus helpers, SSE stream parser, live revision polling)
  shared/               Browser & server domain logic (Zod schemas, DTOs, money/FX BigInt math, time zones, route geometry, .ics generator)
  server/
    core/               PostgreSQL/Kysely client, typed schema, env parsing, HTTP error & route wrappers
    auth/               Auth.js setup, session handling, per-trip authorization boundary (access.ts)
    modules/<feature>/  Services, SQL repositories & DTO mappers (trips, items, covers, dashboard, account, places, invitations, checklist, ideas, reminders, gmail, ai, usage)
  data/                 Bundled place & airport datasets
db/migrations/          Ordered PostgreSQL SQL migrations (0001 to 0026)
scripts/                Dev runner, embedded DB, demo seed, reminders CLI, data builder & usage report
tests/unit, tests/db    Vitest unit and PostgreSQL integration suites
```
