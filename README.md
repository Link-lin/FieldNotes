# Field Notes (Travel Planner)

A private trip planner: a globe of every trip, and a page per trip with a day-by-day itinerary, a theme-styled vector day map (with offline bundled coastline fallback), booking tasks and planned costs. Product scope is in [PRD.md](PRD.md); architecture in [docs/design/technical-design.md](docs/design/technical-design.md).

**Built so far:** Google sign-in (and, if you set them up, Apple and WeChat) with an owner allowlist, three per-account themes (Paper, Instrument, Archipelago) managed on `/settings` alongside **Gmail bookings** (opt-in read-only Gmail OAuth connection with AES-256-GCM encrypted tokens, bounded in-memory PDF ticket/receipt text extraction, opt-in 1-click paid spend recording on verified email quotes, and Gmail confirmation deep links; `GMAIL-1`–`GMAIL-8`), **Booking reminders** (opt-in booking-due email digests with 1/3/7 day lead time; `BOOK-5`–`BOOK-6`), Sign-in methods, and account deletion, an integrated **AI Planner** (`CLIProxyAPI` `/v1/responses` or `/v1/chat/completions`) with live SSE tool-step status pills (`CHAT-8`), detached background run execution with live reconnect and explicit cancel (`CHAT-9`, migration `0020_ai_background_runs`), persistent `/trips/new` draft saving & detached background draft runs with a dashboard **Resume your trip draft** card (`CHAT-10`, migration `0021_draft_ai_runs`), and an expandable trip-page chat dock with direct-apply Undo, on-trip Proposals, and an expandable grouped **Overview** drawer with per-group batch apply/dismiss (`CHAT-1`–`CHAT-7`, `CHAT-11`), trips (create, edit, time-zone change, delete, reuse non-flight places into a clean new trip & copy clean shareable recommendations `DASH-9`, and an optional cover image), dashboard globe, trip list, and yearly **Recorded spending** (`BUDGET-9`), trip page with 4-tab **Itinerary / Bookings / Ideas / Prep** navigation (packing checklist `PREP-1`–`PREP-3`, unscheduled ideas shortlist with collaborative starring & **Top starred** sorting `IDEA-4`, paste-a-map-link extraction, atomic promote, and free-window **Pick from Ideas** dividers `IDEA-1`–`IDEA-3`, inline `< 16 ms` optimistic day shorthand quick-add `PLAN-9`, `±30m` & move-to-day schedule shifting `PLAN-10`, booking tasks, events with inline Paid spend & copyable Confirmation # `BUDGET-8`, exact per-currency Planned vs. Paid cards, and per-trip display-only converted budget overview with manual rates and privacy-safe ISO-code-only reference rate refresh `BUDGET-10`, migration `0022_trip_fx_rates`), ongoing **Today** focus mode with live midnight rollover (`TRIP-14`), `⌘K` quick-jump command palette & `j`/`k` timeline stepping (`TRIP-15`), per-day titles and notes (`PLAN-7`), nightly lodging span and itinerary sanity-check engine fed with server-routed drive times (`PLAN-6`, `PLAN-8`), RFC 5545 `.ics` calendar export & monochrome print sheets (`TRIP-12`), offline read-only PWA (`TRIP-13`), AI-draft review (**Mark as reviewed** / **Mark all reviewed** with Undo), editing events and trip details in place in one right-hand panel, a theme-matched MapLibre GL vector day map with server-cached street-following `Drive | Walk` routing (`POST /api/routes/legs`), stepped single-day `PathStrip`, directional route chevrons, and separated single-day pins (with offline bundled coastline fallback and optional Google road-route view), sharing by email or single-use link with roles, an event view/editor with a themed `VectorEventMap` (curved great-circle flight arcs from bundled airport coords + pinned venue mini-maps + unpinned Google Embed fallback) and interactive `PinPickerMap` drag/click placement, place-name lookup and automatic coordinate pins, live updates, and privacy-safe daily usage counts.

Owners share a trip from its **Share** dialog: invite one email with a role (**viewer** reads, **editor** also changes events, bookings and notes, **owner** also edits the trip, shares it and deletes it), send the one-time link by email (when the server has email set up, see `SMTP_URL` below; otherwise copy it and send it yourself), or invite someone **by link** with just a name or note (for a contact without a Google address; whoever opens the link first joins), and change a role, revoke access or send a new link later. The invitee opens the link, signs in with the matching account and gets that role. The person who created a trip is always an owner. When an owner deletes their account (from `/settings`), each trip they own stays with another owner, goes to someone they choose (the next person in line is suggested) or is deleted; a trip always keeps an owner.

## Demo

![A tour of Field Notes: the globe of trips, a day with its outline map, and bookings](docs/images/tour.gif)

These are the demo trips (made-up data) on a desktop and a phone, shown in the Paper theme.

**Every trip on one globe.** The dashboard lists the trips you own or were invited to by date, with a globe of approximate destinations. The list works without the globe.

![The dashboard: the trip list and a globe with the Hawaii trip selected](docs/images/dashboard.png)

**A day at a time.** A trip's itinerary is by day, with a day map of the day's stops, flights as boarding passes, prices marked as estimates or quotes, and a clear tag on anything an AI drafted.

![A trip day: a flight, a rental car, a check-in and dinner on a timeline, with the day's stops on a map](docs/images/trip.png)

| | |
|---|---|
| ![The bookings view: what is due now and what is coming up](docs/images/bookings.png)<br>**Bookings.** What still needs booking, with book-by dates. | ![The Share dialog, listing people with their roles](docs/images/share.png)<br>**Share by role.** Viewers read, editors change events, owners also manage the trip. |
| ![The dashboard and a day's timeline on a phone](docs/images/phone.png)<br>**On a phone.** The same trips, in one column. | |

To see every screen yourself without entering anything, load the demo trips into a local copy (what they hold is described under [Test trips](#test-trips)):

```sh
npm install && cp .env.example .env.local   # fill in the values under Setup
npm run dev                                 # open http://localhost:3000 and sign in once
npm run db:seed:hawaii                      # in a second terminal: loads the six demo trips
```

The loader is a development tool and refuses to run in production, so a Docker install starts empty. To look around the demo, run it locally as above.

## Requirements

Node.js 22 or later and npm. PostgreSQL 16 or 17 is optional: `npm run dev` runs a local embedded server for you.

## Setup

```sh
npm install
cp .env.example .env.local      # then fill in the values below
npm run dev                     # http://localhost:3000
```

`npm run dev` starts the local PostgreSQL (port 5433, data in `.pgdata/`) if it isn't already running, applies any new migrations, then starts the app. Ctrl+C stops both. If `DATABASE_URL` points somewhere else, or a database is already running on that port, it uses that database and doesn't start or stop anything. `npm run db:start` (the database on its own), `npm run db:migrate` (migrations on their own, as in production) and `npm run dev:app` (the app only) are still available.

In `.env.local`:

- `AUTH_SECRET`: run `npx auth secret` or `openssl rand -base64 33`.
- `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`: create an OAuth client (type "Web application") in Google Cloud Console → APIs & Services → Credentials. Add `http://localhost:3000/api/auth/callback/google` as an authorized redirect URI.
- `TOKEN_ENCRYPTION_KEY` (optional): dedicated secret for AES-256-GCM encryption of stored Gmail OAuth tokens; when unset, a key is derived via HKDF-SHA256 from `AUTH_SECRET`. See [Gmail booking sync](#gmail-booking-sync).
- `TRIP_OWNER_EMAILS`: your Google address (comma-separated for more than one). Only these accounts can create trips. A Gmail address matches whatever the dots, `+tag` or googlemail.com spelling.
- `GOOGLE_MAPS_EMBED_API_KEY` (optional): shows a Google map in each event's side panel and enables **Road route** on a day tab. In Google Cloud Console, enable the **Maps Embed API**, create an API key, and restrict it to **Maps Embed API only** and to your site (for example `http://localhost:3000/*`). The road iframe loads only after a user selects it and sends that segment's pinned coordinates to Google. Without the key the theme-styled MapLibre vector day map (with bundled offline coastlines fallback) and external Google Maps links still work. You do not need to enable Maps JavaScript or Routes API for this feature.
- `VECTOR_TILE_URL` and `VECTOR_GLYPHS_URL` (optional; `NEXT_PUBLIC_VECTOR_TILE_URL` / `NEXT_PUBLIC_VECTOR_GLYPHS_URL` remain supported as fallbacks): runtime-configurable public OpenMapTiles TileJSON and font glyphs URLs used by `VectorDayMap`, `VectorEventMap`, and `PinPickerMap` (defaulting to OpenFreeMap `https://tiles.openfreemap.org/planet` and `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`). Public `(z, x, y)` tile requests omit credentials/cookies and send zero trip data, stops, or place names, though the tile host sees the viewed geographic tile area and browser IP.
- `ROUTING_BASE_URL` (optional): server-side OSRM routing base URL when `GEOAPIFY_API_KEY` is unset (`"off"` disables upstream routing; when unset, `drive` uses `routing.openstreetmap.de/routed-car` with `router.project-osrm.org` fallback and `walk` uses `routing.openstreetmap.de/routed-foot` under 1 req/s public pacing). `POST /api/routes/legs` rounds coordinates to 4 decimals (`~11 m`), skips `< 0.03 km` / `> 250 km` legs, and caches responses in-memory (`24h` success / `30s` failure) with zero trip or user metadata sent upstream.
- `FX_RATES_URL` (optional): reference exchange-rate upstream base URL (`"off"` disables external rate lookups; when unset, queries Frankfurter ECB feed with `open.er-api.com` fallback under 1 req/s public pacing and 1h LRU cache). `POST /api/trips/[tripId]/exchange-rates/refresh` sends only 3-letter ISO currency codes upstream, with zero trip or user identifiers or amounts.
- `GEOAPIFY_API_KEY` (optional): looks up place names for the day map when you choose **Find place on map** in an event's Place & map section, and on its own whenever an event with a place name but no map link is added or its place changes. An automatic lookup pins the event only when there is one clear match, a few seconds later, and the event view says the pin was found automatically; you can move or remove it in the editor. Create a Geoapify project and key, then add it here; restart `npm run dev`. Only the place name and trip destination go to Geoapify. Without this key, manual links and coordinates still work. The Google Maps Embed key cannot perform this lookup.
- `AUTH_APPLE_ID`, `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID` and `AUTH_APPLE_PRIVATE_KEY` (optional; all four are needed): add **Continue with Apple** next to Google on the sign-in screen. See [Signing in with Apple](#signing-in-with-apple).
- `AUTH_WECHAT_ID`, `AUTH_WECHAT_SECRET` and `AUTH_WECHAT_PLATFORM` (optional; the first two are both needed): add **Continue with WeChat** next to Google on the sign-in screen. See [Signing in with WeChat](#signing-in-with-wechat).
- `SMTP_URL` and `MAIL_FROM` (optional, both needed): make the Share dialog email each invitation instead of leaving you to copy it, and enable opt-in booking-due email reminders (`BOOK-5`–`BOOK-6`) on `/settings`. `SMTP_URL` is your mail service's address with its login, for example `smtps://user:password@smtp.example.com:465` (or `smtp://…:587`; percent-encode special characters in the password) and `MAIL_FROM` an address it lets you send from, for example `Field Notes <notes@example.com>`. Any SMTP service works (your mail provider, or Resend, Postmark, Mailgun); send from a domain with SPF and DKIM so invitations don't land in spam. Invitation emails hold only the trip title, your name, what the role allows and the link; booking reminders hold only trip/item titles, due dates and links (never confirmation codes, notes or prices). To try it without sending real mail, run a mail catcher such as Mailpit and use `SMTP_URL=smtp://localhost:1025`. If sending an invitation fails, the invitation is kept and the dialog shows the message to copy.
- `REMINDER_CRON_SECRET` (optional): shared Bearer secret guarding `POST /api/internal/reminders/run` for daily booking-due email reminder sweeps (see [Self-hosting with Docker](#self-hosting-with-docker)).
- `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, and `AI_API_MODE` (optional): configure the in-app AI trip planner (for example `CLIProxyAPI` at `http://127.0.0.1:8317/v1`, or `http://host.docker.internal:8317/v1` / a Compose service name when running the app in Docker). Leave `AI_BASE_URL` blank to run without an AI provider; manual trip creation and editing work normally. `AI_MODEL` defaults to `gpt-5.4`; `AI_API_MODE` defaults to `responses` (`${AI_BASE_URL}/responses`) and accepts `chat` (`${AI_BASE_URL}/chat/completions`).
- `APP_ORIGIN`: `http://localhost:3000` locally; your https origin in production. Every write must come from this origin, and Auth.js uses it for callback URLs unless `AUTH_URL` is set.

## Gmail booking sync

Regular sign-in asks Google only who you are (`openid email profile`). Users who want the AI Planner to search their own booking confirmation emails can opt in on `/settings` (**Gmail bookings** → **Connect Gmail**), which requests read-only `gmail.readonly` access and stores encrypted tokens per user (raw emails are never saved).

One-time Google Cloud Console setup (~2 minutes, reusing your existing `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`):

1. Enable the **Gmail API** under **APIs & Services → Library → Gmail API → Enable**.
2. Under **APIs & Services → Credentials → your OAuth 2.0 Client ID**, add Authorized redirect URIs:
   - `http://localhost:3000/api/integrations/gmail/callback` (local)
   - `<APP_ORIGIN>/api/integrations/gmail/callback` (production)
3. Under **OAuth consent screen → Audience / Test users**, add each `@gmail.com` account that will connect Gmail.

**Testing mode vs. Production:** Leaving the Google OAuth consent screen in **Testing** mode requires no Google security verification audit, and Google expires refresh tokens after 7 days (Field Notes detects `invalid_grant`, marks the connection `Reconnect needed`, and offers a 1-click **Reconnect Gmail** link). Switching an app with a restricted scope (`gmail.readonly`) to **In production** without verification is blocked or shows an unverified-app warning and requires Google's restricted-scope verification audit for external users; for personal/self-hosted use, **Testing** mode with listed test users is the simplest path.

## Signing in with Apple

Google stays the default. If the people you share trips with would rather use their Apple ID, you can add **Continue with Apple** as another way to sign in. Field Notes asks Apple only who is signing in: it keeps Apple's ID for the person, the name Apple sends (only the first time they approve the app) and, if they choose to share it, their email, and no avatar or token. Someone who shares their email is treated like a Google account with that address: it can be on `TRIP_OWNER_EMAILS` or accept an email invitation. Someone who picks **Hide My Email** has no address to match, so, like a WeChat account, they can join a trip you share **by link** (**Share** → **By link**) with any role, but can't accept an email invitation or create trips until they connect Google (**Account menu** → **Settings** → **Sign-in methods**).

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership and a public **https** site: Apple refuses `http` and `localhost`. To try it before you deploy, run the production build (`npm run build && npm start`) behind a tunnel such as Cloudflare Tunnel or ngrok and use the tunnel's https address as `APP_ORIGIN` (the dev server refuses requests from other host names). In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources):

1. **Identifiers** → add an **App ID** (type App) with **Sign in with Apple** switched on. Apple groups web sign-in under one, whatever you name it.
2. **Identifiers** → add a **Services ID** (for example `com.example.fieldnotes.web`) with **Sign in with Apple** on, then **Configure**: pick that App ID as the primary one, put your site's host name (no `https://`) under **Domains and Subdomains**, and `<APP_ORIGIN>/api/auth/callback/apple` under **Return URLs**. The Services ID is `AUTH_APPLE_ID`.
3. **Keys** → add a key with **Sign in with Apple** on, configured for that App ID, and download the `.p8` file (Apple shows it once). The key's ID is `AUTH_APPLE_KEY_ID`, and the file's text is `AUTH_APPLE_PRIVATE_KEY`: on one line, write its line breaks as `\n` (or paste just the base64 between the `BEGIN` and `END` lines).
4. Your **Team ID** (on the account's Membership page) is `AUTH_APPLE_TEAM_ID`.

Put the four in `.env.local` (or `.env` for Docker) and restart. Field Notes signs the short-lived secret Apple wants from the key itself, so there is nothing to renew every six months. If **Continue with Apple** doesn't appear, one of the four is empty or the key can't be read; the server log says "Sign in with Apple is switched off" and why. An Apple error page usually means the Services ID, Team ID or Key ID doesn't match the key, or the return URL isn't registered exactly as `<APP_ORIGIN>/api/auth/callback/apple`.

Apple sends the name once. If someone's first attempt was turned away (they had no invitation yet), Apple won't send it again until they stop using Apple ID for Field Notes (in their Apple ID settings, **Sign in with Apple**) and try again; until then the account has no name. Field Notes keeps no Apple token, so there is nothing to revoke when an account is deleted.

## Signing in with WeChat

Google stays the default. If the people you share trips with use WeChat rather than Google, you can add it as a second way to sign in. Someone who signs in with WeChat only can join a trip you share **by link** (**Share** → **By link**) with any role, but WeChat gives no email address, so they can't accept an email invitation or create trips. **Account menu** → **Settings** → **Sign-in methods** connects Google to their account (which gives it an address) or WeChat to yours; either then opens the same account and trips. Field Notes asks WeChat only who is signing in: it keeps a nickname and an ID, no avatar, email or token.

You need a WeChat app that allows your site's host name for web authorization, and its callback is `<APP_ORIGIN>/api/auth/callback/wechat`:

- **For a small circle, a WeChat test account.** Sign in to [WeChat's public-platform sandbox](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login) with WeChat, copy its `appID` and `appsecret`, and set its web authorization (网页授权) domain to your site's host name (no `https://`). Each person has to follow the test account (its QR code is on that page) before they can sign in, and it allows only a limited number of followers (around 100). Leave `AUTH_WECHAT_PLATFORM` as `OfficialAccount`: it works inside WeChat's own browser, so send the invitation link in a WeChat chat and open it there.
- **A WeChat Open Platform website app** shows a QR code to scan on a desktop browser (`AUTH_WECHAT_PLATFORM=WebsiteApp`). WeChat approves these only for verified developers, which is generally limited to registered businesses and not open to individuals outside mainland China.

Put the ID and secret in `.env.local` (or `.env` for Docker) and restart. WeChat sign-in is only as private as your site: the same invitation rules apply, and a new WeChat account is admitted only by an invitation link.

## Self-hosting with Docker

Run Field Notes on your own server with Docker Compose: the app, its own PostgreSQL 17 database and, if you want it, automatic HTTPS. You need Docker with the Compose plugin and a Google OAuth client (see [Setup](#setup)).

```sh
git clone https://github.com/Link-lin/FieldNotes.git && cd FieldNotes
cp docker.env.example .env     # fill it in; the file explains each value
docker compose up -d           # builds the image, starts the database, migrates it, starts the app
```

The first start builds the image, which takes a few minutes. The app then listens on `127.0.0.1:3000` only (change the port with `APP_PORT`). Choose how people reach it:

- **Automatic HTTPS:** point a DNS name at the server and open ports 80 and 443. In `.env` set `APP_ORIGIN=https://that-name` and `APP_DOMAIN=that-name`, then run `docker compose --profile https up -d`. Caddy gets and renews the certificate by itself.
- **Your own reverse proxy:** proxy your HTTPS address to `127.0.0.1:3000` and set `APP_ORIGIN` to that address.
- **Trying it on the same machine:** use `APP_ORIGIN=http://localhost:3000` (Google allows plain http only for localhost).

In Google Cloud Console add `<APP_ORIGIN>/api/auth/callback/google` as an authorized redirect URI, then open the address and sign in with an address from `TRIP_OWNER_EMAILS`. `docker compose ps` shows the app as healthy once it can reach the database (it checks `/api/health`). To have invitations emailed and enable opt-in booking-due reminders, set `SMTP_URL`, `MAIL_FROM`, and `REMINDER_CRON_SECRET` in `.env` (see [Setup](#setup)), run `docker compose up -d`, and schedule a daily host cron job using either the HTTP endpoint or the CLI command:

```sh
# Option A: HTTP trigger (requires REMINDER_CRON_SECRET + SMTP_URL + MAIL_FROM)
0 8 * * * curl -fsS -X POST -H "Authorization: Bearer $REMINDER_CRON_SECRET" https://<APP_DOMAIN>/api/internal/reminders/run

# Option B: Direct CLI inside the running app container
0 8 * * * docker compose exec -T app npm run reminders:send
```

| Task | Command |
| --- | --- |
| Update | `git pull && docker compose up -d --build` (new migrations run before the app starts) |
| Logs | `docker compose logs -f app` |
| Stop | `docker compose down` (your data stays in the `db-data` volume) |
| Back up | `docker compose exec -T db pg_dump -U fieldnotes fieldnotes \| gzip > fieldnotes-$(date +%F).sql.gz` |

To restore a backup into an empty database (this deletes the data now in the database), use the same `--profile` flags you start with: `docker compose down`, `docker volume rm fieldnotes_db-data`, `docker compose up -d db`, then `gunzip -c fieldnotes-….sql.gz | docker compose exec -T db psql -U fieldnotes fieldnotes`, then `docker compose up -d`. Deleting a trip or account removes it from the live database at once, but any backup you've kept still contains it until you delete that backup.

## Checks

```sh
npm run format        # Prettier rewrites the TypeScript and JavaScript; format:check only checks
npm run lint
npm run typecheck
npm test              # unit + PostgreSQL integration tests (starts a throwaway embedded PostgreSQL)
npm run test:unit
npm run test:db
npm run build
```

`BUILD_STANDALONE=1 npm run build` produces `.next/standalone` for a container or a plain `node server.js` deployment (copy `.next/static` into `.next/standalone/.next/static`).

## Test trips

`npm run db:seed:hawaii` loads six test trips into your local database for the first address in `TRIP_OWNER_EMAILS` (or `npm run db:seed:hawaii -- you@example.com`). Sign in to the app once first so your account exists, and keep the database running (`npm run dev` in another terminal). Running it again replaces the test trips; your other trips are not touched.

- **Hawaii test trip** (starts three weeks from today, 32 events): every event type; timed, date-only, undated and outside-the-trip events; booked, scheduled-but-unbooked, placeholder, overnight and undated flights (one with no airports yet); an event in another time zone; a return visit to the same place on another day; pins from Google, Apple Maps, OpenStreetMap and pasted coordinates; a shortened and a look-alike link that don't pin; overdue, due-today, upcoming and undated booking tasks; AI drafts with unverified and confirmed prices, and two the owner has marked reviewed (one a flight placeholder, now pinned at its arrival airport); a second currency; a budget; sharing entries in every state and role (an editor, a pending owner, an expired editor, a revoked viewer and a pending invitation by link) in **Share**; and a cover (an abstract picture made for the test trips) in place of the stamp.
- **Kyoto long weekend**: a past trip over budget, owned by a made-up friend (Sam Rivera) and shared with you as a **viewer**, so you can see the read-only view, with a cover you can open but not change.
- **Osaka street food** and **Seoul weekend**: small trips owned by Sam where you are an **editor** (you can change events but not the trip or its sharing) and a **co-owner**. In Hawaii's **Share** dialog, Sam is an editor and the pending, expired and revoked entries show other roles.
- **Lisbon & Porto**: far in the future, no events and no globe point, with Sam as a co-owner. In **Delete my account** it stays with Sam, Hawaii asks who takes over, and Kauaʻi and Seoul (nobody else on them) would be deleted.
- **Kauaʻi long weekend**: happening now (yesterday to tomorrow), so opening it defaults to **Today** (`TodayFocusCard` with active/next stop, copyable hotel `Ref:`, Gmail confirmation link, and a `10h` free window with shortlisted Kauaʻi ideas to promote), while the dashboard shows Travelling now and **Up next** picks tonight's dinner.

Book-by dates are relative to the day you run it, so re-run it to reset the overdue and due-today states. Deleting and undoing an event, time-zone changes, and signing in as a viewer still need doing by hand. Development only: it refuses to run with `NODE_ENV=production`.

## Usage report

`npm run pilot:report` prints the daily usage counts recorded in `usage_counts` (PRD: Validation and MVP acceptance): totals, weekly figures and rates. It reads `DATABASE_URL` from `.env.local`, so the database must be running (`npm run dev` or `npm run db:start`). The counts hold no account, trip or content data.

## Data

`src/data/` holds the bundled place and airport lists (see its SOURCES.md). `npm run data:build` regenerates them; it downloads Natural Earth and OurAirports files, so it needs network access.

## Layout

```text
src/
  app/                  routes: pages and API route handlers (thin), and the site icons
  features/             screens, one folder per component, children nested inside
    dashboard/Dashboard/        Hero, DraftResumeCard, TripList, RecordedSpending, Globe, ...
    settings/SettingsPage/      ThemePicker, GmailSection, RemindersSection, Sign-in methods, DeleteAccountDialog
    trips/TripPage/             TripHeader, TripViewNav, BookingList, IdeasView, PrepView, PrepIdeaProposals, DayKeys, Timeline, MapPanel, CostsSection, ShareDialog, ...
    trips/EventPanel/           the event view and its in-place editing (the trip page's side panel, and the phone event page)
    trips/TripDetails/          the trip details and New trip panel
    trips/                      also what those share: FlightCard, StopNumber, TripTitleField, trip-days.ts, trip-edit.ts
    auth/SignInCard/            the sign-in card, also on the invitation page
    invitations/InvitePage/     invitation link landing: stage, sign in, accept
  components/
    ui/                 shared building blocks: Button, Field, SidePanel, InlineEdit, EditSection, SaveStatus, Toast, Menu, SegmentedControl, Section, Tag, Card, ...,
                        and form controls several screens use: MoneyInput, TimeZoneSelect, DestinationInput
    layout/             AppShell, AppHeader (with AccountMenu), ThemeProvider, PageMessage
  styles/               global CSS: tokens, base, utilities, motion (cascade layers)
  lib/                  browser helpers: api, format, cx, dialog, values read after hydration, the dashboard's return state
  shared/               used by browser and server: zod schemas, DTO types, places, time, money, map links, theme, trip insights, .ics generator
  server/
    core/               db client and schema types, env, HTTP helpers and the route() wrapper
    auth/               Auth.js setup, session, actor, sign-in gate, per-trip access checks
    modules/<feature>/  service (rules), repository (SQL), mapper (DTOs): trips, items, covers, dashboard, account, places, invitations, usage, gmail, ai
  data/                 bundled place and airport lists
db/migrations/          SQL migrations
Dockerfile, docker-compose.yml, docker/, docker.env.example   self-hosting with Docker (see above)
scripts/                dev start, dev database, test trips, data build and pilot report
tests/unit, tests/db    Vitest projects
```

Each component folder holds `Name.tsx` (markup and behavior) and `Name.module.css` (its styles). Components made only of shared building blocks have no CSS file of their own. Route handlers call services; services check access with `server/auth/access.ts` and never skip it.
