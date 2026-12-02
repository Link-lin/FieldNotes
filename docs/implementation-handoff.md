# Field Notes: implementation handoff

Read this first, then [AGENTS.md](../AGENTS.md). Keep this file to about one page: replace sections rather than adding to them; history is in git.

## Where things stand

- **Validation:** `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test` (unit + embedded PostgreSQL), and `npm run build` pass.
- **Built:**
  - **Core app:** Google sign-in (plus optional Apple and WeChat) with an owner allowlist; sharing by email or single-use link with roles (`viewer`, `editor`, `owner`); dashboard globe and list (`DASH-1`–`DASH-8`, `ATLAS-1`–`ATLAS-7`); trip page with Itinerary, Bookings, day keys, in-place event and trip-detail editing, costs and budget, trip covers, outline day map with optional Google road route, live updates (`TRIP-11`), automatic pins (`MAP-2`), AI-draft review (**Mark as reviewed** / **Mark all reviewed** with Undo), and privacy-safe daily usage counts.
  - **Themes & `/settings`:** Three per-account themes (**Paper**, **Instrument** default, **Archipelago**; `THEME-1`–`THEME-3`). Theme switching, **Gmail bookings** (`GMAIL-1`–`GMAIL-2`), Sign-in methods (when Apple or WeChat is configured), and Account deletion (`DeleteAccountDialog`) live on `/settings`. `AppHeader` holds only the logo, `Atlas` link, and simplified `AccountMenu` (identity summary → **Settings** → **Sign out**).
  - **Gmail booking sync (`GMAIL-1`–`GMAIL-5`):** Migration `0016_gmail_connections`, AES-256-GCM token encryption (`src/server/modules/gmail/crypto.ts`), HTML stripping & Luhn/SSN/passport PII scrubbing (`scrub.ts`), incremental Google OAuth (`/api/integrations/gmail/{connect,callback}` + `DELETE /api/integrations/gmail`), `/settings` **Gmail bookings** card, read-only AI Planner tools (`search_gmail_bookings`, `read_gmail_message`) with post-read direct-apply prompt-injection lock and server-verified `emailEvidence` (`Booked` + confirmed `quote` proposals requiring explicit **Apply**), and **Scan Gmail** / **Reconnect Gmail** / email-source badges / shared-trip privacy caution across `/trips/[tripId]` and `/trips/new`.
  - **In-app AI Planner (`CHAT-1`–`CHAT-7`):** Full server engine in `src/server/modules/ai/` (dual-mode SSE adapter for `/v1/responses` and `/v1/chat/completions`, bounded tool loop, context snapshots, per-user rate limit, `trip_chat_messages` + `trip_proposals` repositories/services, and atomic `POST /api/trips` with `initialItems` + `initialMessages`), unified `/trips/new` split workspace (`NewTripWorkspace` + `AiChatPanel`), and expandable trip-page AI chat dock (`TripChatDock` + `AiChatPanel`) with direct-apply Undo and in-place on-trip Proposals (`ProposalBar`, `ProposedCard`, `TripProposalBanner`, inline diff & delete overlays).
  - **On-the-Road Essentials Phase 1 (`PLAN-6`–`PLAN-8`, `TRIP-12`):** Migration `0017_trip_day_notes`, `PUT /api/trips/[tripId]/days/[date]` (with `TripDetailDTO.dayNotes`, version bumping, and AI Planner context inclusion), pure nightly lodging & sanity-check engine (`src/shared/trip-insights.ts`), and RFC 5545 `.ics` generator + `GET /api/trips/[tripId]/calendar.ics` (`src/shared/ics.ts`).
- **Not built yet:**
  - **On-the-Road Essentials Phase 2:** Trip-page UI for day titles/notes, continuing lodging pills, sanity warnings, `.ics` export / print buttons (`@media print`), and offline read-only PWA (`TRIP-13`).
  - **ATLAS-4 click-the-globe point picker** (catalog search works).
- **Still open for hand checks:**
  - **Editing in place, Back/Forward & Bookings/map:** each value and section on Hawaii, flight Booked & type change, two-tab conflict handling, browser Back/Forward and reload with panel URLs, Bookings **Mark booked** / due-date focus, Road route starting at airport by name, and outline map trackpad/mouse feel at `1100`/`1400`/`2000` px.
  - **Roles & account deletion:** editor on Osaka, co-owner on Seoul, Share role pickers/promotion, and **Delete my account** with a spare demo account (transfer vs delete).
  - **Trip covers:** real iPhone/Safari photo and HEIC upload, stripping GPS metadata (`exiftool`/Preview), and panorama refusal.
  - **Real external providers & server deploy:** Docker Compose on the target server with `--profile https`, Google callback URI, backup/restore drill, plus real Apple (via HTTPS), WeChat (test account), and SMTP invitation email delivery.

## Run it

1. `npm install`, then `npm run dev`. This starts the local database if needed, applies migrations and starts the app; Ctrl+C stops both.
2. Sign in once, then run `npm run db:seed:hawaii` in another terminal to load the six demo trips. Run it again to reset them.
3. Before every commit, run `npm run format`, `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`.

`.env.local` needs `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `TRIP_OWNER_EMAILS`, plus optional `GOOGLE_MAPS_EMBED_API_KEY`, `GEOAPIFY_API_KEY`, `SMTP_URL`/`MAIL_FROM`, Apple/WeChat credentials, and `AI_BASE_URL`/`AI_API_KEY`/`AI_MODEL`/`AI_API_MODE` (see `.env.example` and the README). Never commit `.env.local`.

## Next steps

1. **On-the-Road Essentials Phase 2:** Build trip-page UI for day titles/notes, continuing lodging pills, sanity warning banner, `.ics` export + print layout, and offline read-only PWA (`TRIP-13`).
2. **Live provider & Gmail smoke test:** Enable the Gmail API + redirect URI in Google Cloud Console, connect Gmail on `/settings`, point `AI_BASE_URL` at your `CLIProxyAPI` endpoint, and exercise `/trips/new`, **Scan Gmail**, and email-verified proposals with real bookings.
3. **Hand checks before launch:** Run through the still-open hand checks above (Docker HTTPS, real Apple/WeChat/SMTP, roles, covers, editing in place, Back/Forward, Bookings/map) and backup/restore drills.

## Open decisions for the owner

- **Before launch:** Public sign-in shell vs VPN-only ingress, and backup retention schedule for `pg_dump`.
- **Later scope:** Currency conversion (owner-entered rate vs live server-side rates) and paid-spend reporting.

## Working notes

- **iCloud:** The original folder under `~/Documents` is iCloud-synced; watch for untracked conflict copies (`name 2.ts`, `.git/index 2`, `.next/types/routes.d 2.ts`) and never commit them (`npm run build` clears stale `.next` copies).
- **Scratch & README images:** `.e2e/` is gitignored and safe to delete. `docs/images/` (tour GIF and screenshots) are captured from `npm run db:seed:hawaii` in a production build at `1440×900` (2×) with Maps/lookup keys blank so nothing leaves the machine.
- **Git:** Work on a branch and merge into `main`; the owner pushes to `https://github.com/Link-lin/FieldNotes.git`.
- **Pinned versions:** Vitest 3.2.7 (4.x failed to install) and Kysely 0.28.x (Auth.js adapter peer range).
- **Sandboxed runs:** Embedded PostgreSQL needs shared memory and refuses to run as root (`unshare --user --map-user=1000 --map-group=1000 npx vitest run --project db` in root-only containers; run `npm test` unsandboxed locally).
