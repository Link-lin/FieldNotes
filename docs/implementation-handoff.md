# Field Notes: implementation handoff

Read this first, then [AGENTS.md](../AGENTS.md). Keep this file to about one page: replace sections rather than adding to them; history is in git.

## Where things stand

- **Validation:** `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test` (unit + embedded PostgreSQL), and `npm run build` pass.
- **Built:**
  - **Core app:** Google sign-in (plus optional Apple and WeChat) with an owner allowlist; sharing by email or single-use link with roles (`viewer`, `editor`, `owner`); dashboard globe and list (`DASH-1`–`DASH-8`, `ATLAS-1`–`ATLAS-7`); trip page with Itinerary, Bookings, day keys, in-place event and trip-detail editing, costs and budget, trip covers, outline day map with optional Google road route, live updates (`TRIP-11`), automatic pins (`MAP-2`), AI-draft review (**Mark as reviewed** / **Mark all reviewed** with Undo), and privacy-safe daily usage counts.
  - **Themes & `/settings`:** Three per-account themes (**Paper**, **Instrument** default, **Archipelago**; `THEME-1`–`THEME-3`). Theme switching, Sign-in methods (when Apple or WeChat is configured), and Account deletion (`DeleteAccountDialog`) live on `/settings`. `AppHeader` holds only the logo, `Atlas` link, and simplified `AccountMenu` (identity summary → **Settings** → **Sign out**).
  - **AI Planner Phase 1 foundation:** Legacy `/import` JSON-paste flow and external MCP/OAuth connector have been removed cleanly (reusable `items.ai.ts`, `updateItemByAi`, `deleteItemByAi`, `reviewItems`, `drafts.ts`, `DraftsNote`, `autoPin`, `rate-limit.ts`, and `usage` retained). Migration `0015_ai_chat` adds `trip_chat_messages` and `trip_proposals`, drops legacy `oauth_*` tables, and `aiConfig()` validates `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (`gpt-5.4` default), and `AI_API_MODE` (`responses` default, or `chat`).
- **Not built yet:**
  - **Phase 2:** `src/server/modules/ai/` (`CLIProxyAPI` `/v1/responses` + `/v1/chat/completions` streaming adapter, tool loop, chat/proposal repositories and services) and API routes (`/api/trips/[tripId]/chat`, `/api/trips/[tripId]/proposals/[proposalId]/{apply,dismiss}`, `/api/ai/chat/draft`, extended `POST /api/trips`).
  - **Phase 3:** `/trips/new` split workspace, expandable right-hand `AiChatPanel` dock on `/trips/[tripId]?chat=1`, and in-place on-trip Proposal overlays + `ProposalBar`.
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

1. **Phase 2:** Implement `src/server/modules/ai/` and chat/proposal API routes with unit and PostgreSQL integration tests (against a local mock `/v1/responses` + `/v1/chat/completions` SSE server).
2. **Phase 3:** Implement `/trips/new` split workspace, expandable `AiChatPanel`, and in-place on-trip Proposals across Paper, Instrument, and Archipelago at `390`, `768`, and `1440` px.
3. **Hand checks before launch:** Run through the still-open hand checks above (Docker HTTPS, real Apple/WeChat/SMTP, roles, covers, editing in place, Back/Forward, Bookings/map) and backup/restore drills.

## Open decisions for the owner

- **Before launch:** Public sign-in shell vs VPN-only ingress, and backup retention schedule for `pg_dump`.
- **Later scope:** Currency conversion (owner-entered rate vs live server-side rates), paid-spend reporting, calendar `.ics` export, and printable day sheets.

## Working notes

- **iCloud:** The original folder under `~/Documents` is iCloud-synced; watch for untracked conflict copies (`name 2.ts`, `.git/index 2`, `.next/types/routes.d 2.ts`) and never commit them (`npm run build` clears stale `.next` copies).
- **Scratch & README images:** `.e2e/` is gitignored and safe to delete. `docs/images/` (tour GIF and screenshots) are captured from `npm run db:seed:hawaii` in a production build at `1440×900` (2×) with Maps/lookup keys blank so nothing leaves the machine.
- **Git:** Work on a branch and merge into `main`; the owner pushes to `https://github.com/Link-lin/FieldNotes.git`.
- **Pinned versions:** Vitest 3.2.7 (4.x failed to install) and Kysely 0.28.x (Auth.js adapter peer range).
- **Sandboxed runs:** Embedded PostgreSQL needs shared memory and refuses to run as root (`unshare --user --map-user=1000 --map-group=1000 npx vitest run --project db` in root-only containers; run `npm test` unsandboxed locally).
