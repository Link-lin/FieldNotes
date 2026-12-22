# Travel Planner — Technical Design

**Status:** Baseline v2.2 (AI Planner, Gmail sync + confirmation links, On-the-Road Essentials, and Trip Prep / Ideas / Paid Spend / Booking Reminders built)  
**Product requirements:** [`PRD.md`](../../PRD.md), baseline v2.2

Design-phase history: [archive/technical-design-design-phase.md](archive/technical-design-design-phase.md).

This document describes the system as built. Requirement IDs such as TRIP-10, CHAT-4, PLAN-7, TRIP-12, and TRIP-13 refer to the PRD, which this document does not restate. Setup and commands are in the README; build status is in [`implementation-handoff.md`](../implementation-handoff.md). Layout and visual detail are in [Atlas v1](atlas-v1.md), [Trip page v1](trip-page-v1.md), and [Themes v1](themes-v1.md).

## 1. Overview

### Purpose and scope

Travel Planner is one TypeScript web application with a server-side data-access layer (DAL) and one PostgreSQL database. Users sign in with Google (or Apple or WeChat, when the host sets them up) through Auth.js, and sessions are stored in the database. All trip reads and writes run on the server. The browser never connects to PostgreSQL.

Built: sign-in, the dashboard and globe (including yearly **Recorded spending** `BUDGET-9` and `ATLAS-4` interactive **Globe point** picker), trips, the trip page with 4-tab **Itinerary / Bookings / Ideas / Prep** navigation, events, Planned vs. Paid costs and day map, the event side panel (including inline **Paid** spend and copyable **Confirmation #**), `/settings` (Paper/Instrument/Archipelago theme picker, Gmail bookings OAuth connection, Booking reminders preferences, Sign-in methods, account deletion), shared trips with roles, trip covers, pasted-coordinate pins and automatic Geoapify pins, live updates, usage counts, the full in-app AI planner (`CHAT-1`–`CHAT-12`, migrations `0015_ai_chat`, `0020_ai_background_runs`, `0021_draft_ai_runs`), opt-in read-only Gmail booking sync (`GMAIL-1`–`GMAIL-8`, migration `0016_gmail_connections`, plus in-memory PDF text extraction and server-built Gmail deep links), Milestone 2 On-the-Road Essentials (`0017_trip_day_notes`, `PUT /api/trips/{tripId}/days/{date}`, `src/shared/trip-insights.ts`, `src/shared/ics.ts`, `GET /api/trips/{tripId}/calendar.ics`, continuing lodging strip & Nights helper, inline day title/note editor, `SanityChecks` drawer, `Export` menu & `@media print` sheet, and the installable app that works without internet, [TRIP-13](#working-without-internet-trip-13)), Milestone 3 Trip Prep, Ideas, Reminders & Paid Spend (`0018_trip_prep`, `0019_idea_stars`, packing checklist & ideas shortlist APIs/services and `PrepView`/`IdeasView` UI, recorded paid spend & confirmation refs, dashboard yearly `recordedSpending`, AI `add_checklist_items`/`add_ideas`/`promote_idea` proposal ops & `PrepIdeaProposals` UI, and opt-in booking-due email reminders via `/settings`, `/api/account/preferences`, `/api/internal/reminders/run`, and `npm run reminders:send`), and Milestones 4–12 (`VectorDayMap` with server-cached street routing, continuing-hotel single-day stay anchors, regional **Whole trip** flight arcs, cluster **Zoom in**, `PathStrip`, `VectorEventMap`, `PinPickerMap`, `QuickAddRow`, `CommandPalette`, `DuplicatePlacesDialog`, per-trip display FX rates `0022_trip_fx_rates`, in-memory AI booking PDF/text upload `BOOK-7`/`CHAT-12`, and fast Bookings triage `BOOK-8`). Not built: structured request logging (see [Observability](#observability)).

Out of scope, per the PRD: weather, live flight status, booking and payment processing, currency conversion, split payments, standalone expenses, persistent binary document/PDF storage, live two-way calendar sync, offline writes, simultaneous CRDT co-editing (changes appear within seconds via revision polling; concurrent edits are caught by version/field checks), and any app-owned street basemap, tiles, routing engine or background geocoding outside an explicit editor lookup or automatic pin for a new place name. The dataset is personal: a modest number of trips, at most 250 items each, and a few invited people.

### Stack

All dependencies are pinned exactly.

| Layer | Choice |
|---|---|
| Web and server | Next.js 16.3 (App Router, Node.js runtime; `src/proxy.ts` replaces middleware), React 19.3, TypeScript 5.9 strict |
| Authentication | next-auth 5.0.0-beta.32 (Auth.js v5) with `@auth/kysely-adapter` 1.11 and database sessions |
| Database | PostgreSQL through Kysely 0.28.17 (the adapter's peer range excludes 0.29) and `pg` 8. The default deployment is the owner's own server in Docker, with PostgreSQL 17 in a container ([Container deployment](#container-deployment)); any PostgreSQL 16 or 17 reachable through `DATABASE_URL` works. |
| Validation | zod 4 |
| Maps | `maplibre-gl` (public OpenFreeMap/OpenMapTiles vector basemap with `credentials: "omit"` and 3 bespoke theme styles) + `d3-geo`, `world-atlas` and `topojson-client` for the dashboard globe and offline/non-WebGL bundled SVG fallback; bundled Natural Earth and OurAirports data |
| In-app AI provider | Native Node `fetch` + typed SSE stream parser targeting `${AI_BASE_URL}/responses` (default, e.g., `CLIProxyAPI` + ChatGPT) or `${AI_BASE_URL}/chat/completions` (`AI_API_MODE=chat`), with zero third-party AI SDK dependencies. |
| Tests and local database | Vitest 3.2 (4.x hit an npm install bug in this environment); `embedded-postgres` (PostgreSQL 17) |

### Integrations

- **Google sign-in** (OAuth/OIDC) for identity only (`openid email profile`). Sign-in itself keeps no Google API tokens.
- **Gmail booking sync** (optional, per-user incremental Google OAuth on `/settings`, `GMAIL-1`–`GMAIL-5`): requests read-only `https://www.googleapis.com/auth/gmail.readonly` using the existing Google OAuth client (`AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`). Access and refresh tokens are encrypted at rest with AES-256-GCM in `user_gmail_connections` (HKDF-SHA256 key derived from `TOKEN_ENCRYPTION_KEY` or `AUTH_SECRET`) and revoked/deleted on disconnect or account deletion. Raw email bodies are never stored or logged.
- **Apple sign-in** (optional, OIDC) for identity only, on Apple's one host (`appleid.apple.com`). Only the account's `sub`, the name Apple sends once and, unless the person hides it, a verified email are kept; no token and no avatar. Without credentials the button doesn't appear.
- **WeChat sign-in** (optional, OAuth) for identity only, on WeChat's two fixed hosts (`open.weixin.qq.com` for the authorization page, `api.weixin.qq.com` for the token and profile calls). Only a nickname and the account's `unionid` or `openid` are kept; no avatar, email or token. Without credentials the button doesn't appear.
- **Google Maps Embed API** (optional key) for an opened event's map and the opt-in day road route. Neither loads until the user opens it.
- **Geoapify forward geocoding** (optional server-only key) resolves non-flight place names for **Find place on map** in the event editor, and on its own for an event's new place name (automatic pins, MAP-2). Only the place and destination are sent; in the editor candidates are shown before the user confirms a pin, and an automatic pin is only ever a single clear match. The provider permits its coordinates on the day map with Geoapify and OpenStreetMap attribution.
- **Privacy-safe server-cached street routing** (`src/server/modules/places/routing.service.ts`, `POST /api/routes/legs`): resolves driving or walking legs using ONLY 4-decimal-rounded (`roundRouteCoord`, ~11 m) anonymous `[lat, lon]` coordinate pairs (never exact doorstep precision, trip IDs, place names, or user identifiers), with a 24-hour positive / 30-second negative in-memory LRU cache (`MAX_CACHE = 1000`), `isGroundLegRoutable` (`0.03 km`–`250 km`) short-circuiting, and 5-second timeouts. Prefers Geoapify Routing API when `GEOAPIFY_API_KEY` is set, else custom `ROUTING_BASE_URL` (or disabled when `"off"`); when unset, uses public `routing.openstreetmap.de/routed-car` (falling back once to `router.project-osrm.org`) for `drive` and `routing.openstreetmap.de/routed-foot` for `walk` under a `>= 1 req/s` upstream pacing gate, falling back gracefully to straight/geodesic geometry without throwing.
- **Public vector map tiles** (`OpenFreeMap` by default, runtime-configurable via `VECTOR_TILE_URL` / `VECTOR_GLYPHS_URL`) serve public OpenMapTiles `(z, x, y)` tiles and `Noto Sans` font glyphs to the browser via `MapLibre GL JS` with `credentials: "omit"`. Fetching tiles reveals only the viewed geographic tile area and browser IP to the tile host while sending zero trip metadata, stop coordinates, place names, or cookies (`MAP-3`, `ATLAS-7`).
- **External map links** open in a new tab on click; the server never fetches or resolves them.
- **Bundled data** (places, airports, geometry, city labels), so the dashboard globe and the offline/non-WebGL day-map fallback make no third-party request.
- **SMTP server** (optional, chosen by the host) for invitation email only: one message per invitation, to the address the owner typed, carrying the trip title, the sender's name, what the role allows and the single-use link. Without it, or when sending fails, the owner copies the link instead.
- **In-app AI provider** (optional, server-only `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_API_MODE`): outbound server-to-provider HTTPS/HTTP requests (e.g., local `CLIProxyAPI`) triggered only when an authorized owner or editor sends a chat message. When `AI_BASE_URL` is blank, manual planning works with no AI traffic (CHAT-7).

### Key decisions

- One deployable Next.js app and one database; no separate API service, queue, cache or microservice.
- The server-side DAL (`src/server/auth/access.ts`) is the only per-trip authorization boundary.
- The allowlist decides who can create trips. Everyone else needs an accepted invitation, which carries a role (viewer, editor or owner) per trip; the person who created a trip is its primary owner. The default deployment is a public sign-in shell.
- Schedules are local date/time plus an IANA zone; a flight item is one segment in airport-local times.
- One `plan_items` table holds booking state; the booking list is derived.
- Money is exact decimal, grouped by currency, never converted.
- The globe (canvas, `d3-geo`) and day map (SVG outline) use bundled data only.
- Deleting an item is a soft delete with a 10-minute restore.
- In-app AI mutations reuse the existing domain validation (`itemInputSchema`, `scheduleErrors`, `applyAiPatch`, `updateItemByAi`) and enforce server-side invariants: direct apply is restricted to a single low-risk add/edit per turn with Undo; larger, structural, or destructive changes stage validated proposals in `trip_proposals` with `baseVersion` conflict checks.
- Pages follow changes made elsewhere by asking for a short revision string every few seconds while on screen and refreshing the server render when it moves (TRIP-11). No socket or pub/sub: the trip's `version` already moves with every change, and a poll works through any proxy.

## 2. Architecture

### Components

```mermaid
flowchart LR
    B[Browser: responsive trip UI] -->|HTTPS, same-origin| W[Next.js application]
    W --> AUTH[Auth.js session and authorization layer]
    AUTH <-->|OAuth/OIDC| G[Google / Apple / WeChat sign-in]
    W --> DAL[Server-only data access layer]
    DAL -->|Kysely| DB[(PostgreSQL)]
    W -->|SSE stream, server-only| AI[Configured AI provider e.g. CLIProxyAPI]
    W -->|bundled assets and catalog| GEO[World geometry and place index]
    B -->|explicit external link| MAP[Maps website/app]
    B -->|on opening an event or road route| EMB[Google Maps Embed iframe]
```

Next.js renders authenticated pages and exposes same-origin Route Handlers. Route Handlers call feature services in the server-only DAL, which query PostgreSQL through Kysely. UI components never build SQL, hold a database connection or make authorization decisions.

| Component | Responsibilities |
|---|---|
| Next.js UI | Screens, forms, Settings, and AI chat dock; responsive and keyboard-accessible. Client validation is for usability only. |
| Auth.js | Google OAuth (state and PKCE) and, when configured, Apple OIDC (state and nonce, answered by a form post) and WeChat OAuth (state), user and account records, database sessions, sign-out. Email-based account linking is off; a signed-in person's explicit connect adds a method to their own account. |
| Route Handlers | Thin wrappers per [API conventions](#api-conventions). Every handler is a public entry point. |
| AI Planner module | Provider adapter (`/v1/responses` or `/v1/chat/completions`), tool-calling loop, context snapshot builder, and proposal persistence/application (`src/server/modules/ai/`). |
| DAL services | Access checks, validation, time zones, totals, invitations, transactions, DTOs. |
| PostgreSQL | All app, AI chat/proposal, and Auth.js data, with constraints, indexes and transactions. |
| Globe and place catalog | Bundled geometry and place search; the globe shows authorized trip points only. |

### Trust boundaries

1. **Browser to app.** HTTPS; all input is untrusted. Session cookies are `HttpOnly`, `SameSite=Lax` and `Secure` in production. Mutations also need `Origin` equal to `APP_ORIGIN`.
2. **App to database.** TLS, server-only credentials, no DDL at runtime (see [Secrets and configuration](#secrets-and-configuration)).
3. **App to Google, Apple and WeChat sign-in.** Identity only, under the sign-in gate in [Authentication and authorization](#authentication-and-authorization).
4. **App to external sites.** Links open only on click, with `noopener`/`noreferrer`, built from encoded, validated text. Trip content reaches Google only when the user opens an event (its place, pin or airports) or a day road route (that segment's points).
5. **App to configured AI provider (optional).** Outbound server-only requests to `AI_BASE_URL` using server-side `AI_API_KEY`. Model outputs and tool arguments are untrusted and validated through Zod and domain rules before any database write or proposal creation (see [In-App AI Planner](#in-app-ai-planner)).
6. **App to mail server (optional).** Outbound only, over the host's own SMTP service, for invitation email (see [Sharing and invitations](#sharing-and-invitations)). The server logs no address or body, and a mail failure never fails the request that triggered it.

### Request flow

```mermaid
sequenceDiagram
    participant U as Browser
    participant R as Next.js Route Handler
    participant A as Auth.js/DAL
    participant D as PostgreSQL
    U->>R: HTTPS request + session cookie
    R->>A: Resolve session and user ID
    A-->>R: Authenticated user or no session
    R->>A: Check the caller's role (owner, editor or viewer) on the resource
    A->>D: Parameterized query scoped to user/trip
    D-->>A: Authorized rows only
    A-->>R: DTO (no internal tokens/secrets)
    R-->>U: JSON or page data, private/no-store
```

`src/proxy.ts` only sets the per-request CSP nonce, security headers and the return-path header; it is not the authorization boundary. Private pages send an anonymous visitor to sign-in through `pageActor` (`src/server/auth/session.ts`), returning to the requested path and query, which the proxy passes as `x-return-path`. The session, the actor and the trip page's data are read once per server render (React `cache`), so the layout, page and metadata share them. The DAL checks access on every read and write, as the [Next.js authentication guide](https://nextjs.org/docs/app/guides/authentication) requires for Route Handlers and Server Functions.

### Code layout and file map

| Area | Files |
|---|---|
| Routes and pages | `src/app`: `sign-in/page.tsx`, `invite/page.tsx` (public invitation landing), `(private)/page.tsx` (dashboard), `(private)/settings/page.tsx` (Appearance, Sign-in methods, Account), `(private)/trips/new/page.tsx` (unified manual + AI split workspace), `(private)/trips/[tripId]/page.tsx`, `(private)/trips/[tripId]/items/[itemId]/page.tsx` (authorized event page), `(private)/layout.tsx`. Pages fetch data and render one screen component. |
| API | `src/app/api/**/route.ts`, each a few lines on `server/core/http/route.ts` and `server/core/rate-limit.ts` (in-memory fixed-window rate limiter for AI chat endpoints). |
| Auth | `src/server/auth/`: `auth.ts` (Auth.js with the Kysely adapter) and `config.ts` (its configuration), `wechat.ts` (the WeChat provider), `apple.ts` and `apple-return.ts` (the Apple provider, and the page that carries its callback back to the app), `identity.ts` (the verified email a sign-in proves), `link-account.ts`, `session.ts`, `actor.ts`, `sign-in-gate.ts`, and `access.ts`, the per-trip authorization boundary. |
| Domain and data | `src/server/modules/<feature>/`: `*.service.ts` (rules and access checks), `*.repository.ts` (SQL only), `*.mapper.ts` (rows to DTOs). Features: `trips` (with `budget.repository.ts`, `day-notes.repository.ts`, and `time-zone.service.ts`), `items` (with `items.rules.ts`, and `items.ai.ts` for AI item patch validation and merging), `checklist` (`PREP-1`–`PREP-2`), `ideas` (`IDEA-1`–`IDEA-2`), `reminders` (`BOOK-5`–`BOOK-6`, with `reminders.email.ts`), `dashboard`, `account` (with `account.rules.ts` for the order ownership passes), `places` (bundled catalog and airports plus `geocode.service.ts` for the bounded provider call, `geocode.rules.ts` for pure query/matching rules, and `routing.service.ts` for cached street routing), `invitations` (with `invitations.rules.ts` for token, status and staging-cookie helpers and `invitations.email.ts` for the invitation message), `usage` (`usage.rules.ts` and `usage.service.ts`), `covers` (`cover.service.ts`, `cover.repository.ts`, `jpeg.ts`), `gmail` (`crypto.ts`, `scrub.ts`, `pdf-text.ts`, `oauth.ts`, `gmail.repository.ts`, `gmail.service.ts`), and `ai` (`provider.ts`, `tools.ts`, `context.ts`, `sse.ts`, `chat.mapper.ts`, `chat.repository.ts`, `chat.service.ts`, `proposal.service.ts`, `run-manager.ts`, `draft.repository.ts`, `draft-run-manager.ts`). |
| Database | `src/server/core/db/client.ts` and `schema.ts`, `db/migrations/`, `db/migrate.ts` (migration provider), `scripts/migrate.ts` (`npm run db:migrate`), `scripts/dev.ts`, `scripts/dev-db.ts`, `scripts/pilot-report.ts`, `scripts/seed-hawaii.ts` and `scripts/demo-trips.ts`. |
| Shared | `src/shared`: zod schemas, DTO types, AI chat contract (`ai-chat.ts`), place lookup types (`places.ts`), AI draft helpers (`drafts.ts`), time, money, currency codes and names (`currencies.ts`), the FLIGHT-2 booking check (`booking.ts`), map links (`map-links.ts`, including `parseMapUrl`, `firstMapUrl`, pasted coordinates and embed URLs), great-circle/curved leg geometry and route request schemas (`route-geometry.ts`), clean place sanitizer & recommendations formatter (`recommendations.ts`), the trip the dashboard leads with and the flight route line (`trip-status.ts`), the live day (`live-day.ts`), sunrise and sunset (`day-sun.ts`), typed sentences understood on the device (`quick-commands.ts`), nightly lodging spans, sanity checks, and daytime free-window detection (`trip-insights.ts`), pure quick-add parser, time-shift clamping, and paste-a-link extractor (`quick-add.ts`), RFC 5545 `.ics` generator (`ics.ts`), theme names and fallback (`theme.ts`) and redirect helpers (`safe-path.ts`), used by browser and server. `src/lib/client-value.ts` holds browser-only values, `src/lib/ai-stream.ts` parses AI SSE streams, `src/lib/dashboard-return.ts` holds what Back to the dashboard restores (filter, scroll, focus), `src/lib/use-dialog.ts` holds shared dialog behavior and `src/lib/use-inline-field.ts` the state of a value edited in place. `src/shared/fields.ts` holds the field-level save rules. |
| Bundled data | `src/data/places.json` (Natural Earth 10m populated places v5.1.2 plus `world-atlas` 50m country centroids), `src/data/airports.json` (OurAirports large and medium airports with IATA codes), `src/data/map-cities.json` (day-map city labels). Built by `npm run data:build`; sources and licenses in `src/data/SOURCES.md`. |
| UI building blocks | `src/components/ui/<Name>/` (Button, Tag, Field, Card, Banner, Modal, SidePanel, InlineEdit, EditSection, SaveStatus, Toast, Menu, SegmentedControl, Section, TaskList, Logo, Icon, TripCover, and shared form controls: MoneyInput with CurrencyOptions, TimeZoneSelect with `zones.ts`, and DestinationInput) and `src/components/layout/` (AppShell, AppHeader with simplified AccountMenu, ThemeProvider, PageMessage). |
| Screens | `src/features/<feature>/<Screen>/`: `dashboard/Dashboard` (Hero, DraftResumeCard, TripList with TripCard and TripFilters, Globe, GlobeLoading, RecordedSpending), `settings/SettingsPage` (ThemePicker, GmailSection, Sign-in methods, DeleteAccountDialog), `trips/NewTripWorkspace` (NewTripFields, ProposedItinerary), `trips/AiChatPanel` (MessageBody), `trips/live-day` (SkyCard, SmallSkyCard, RunningLate, SomethingElse, CommandAnswer; `use-live-day.ts`), `trips/TripPage` (TripHeader with CoverView, TripViewNav, TripHighlights, AttentionLine, DayStrip, DaySection with QuickAddRow, Timeline with ProposedCard, SidePlace, MapPanel with DayMap and StopList, IdeasView, PrepView, BookingList, CostsSection, AskBar, CommandPalette, ProposalBar, TripProposalBanner, TripChatDock; `useTripPanels.ts`, `proposal-view.ts`), `trips/EventPanel`, `trips/EventPage`, `trips/BookingTask`, `trips/TripDetails`, `trips/TripPage/ShareDialog`, `invitations/InvitePage`, `auth/SignInCard`. |
| Styles | `src/styles` (tokens with one block per theme, base, utilities, motion) plus one `.module.css` per component; see [Themes v1](themes-v1.md). |
| Tests | `tests/unit` (pure logic) and `tests/db` (DAL, migrations, route handlers, sign-in gate and the test-trip seed against embedded PostgreSQL). |
| Configuration | `.env.example` lists variable names only; the README covers Google, Apple, WeChat, SMTP, and AI provider setup. Outbound mail is `src/server/core/mail.ts`; AI env config is `aiConfig()` in `src/server/core/env.ts`. |
| Container | `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `docker/Caddyfile` and `docker.env.example` (see [Container deployment](#container-deployment)); the health route is `src/app/api/health/route.ts` with `src/server/core/health.ts`. |

Code rules:

- Each component has its own folder with `Name.tsx` and `Name.module.css`, nested under the component that uses it. A component used in several places moves up to `components/ui`.
- Global styles are tokens, element defaults and a few utilities, loaded in cascade layers so component modules always win. Shared keyframes are referenced through `--kf-*` variables because CSS modules rename animation names. State that CSS reacts to is a `data-*` attribute (for example `data-lit` for the linked highlight). A component's override of a shared component's style is parent-qualified so it does not depend on CSS load order.
- Route handlers stay thin; rules live in services and SQL in repositories.
- Values that differ between server and browser are never rendered on the server. Currency names are bundled in `src/shared/currencies.ts` (generated once from Node's `Intl.DisplayNames`), because Node and browsers ship different ICU data and the difference caused React hydration mismatch #418. The device time zone, the full IANA zone list and today's date are read after hydration through `useClientValue` (a `useSyncExternalStore` with a server fallback). Until then the zone picker omits **This device** and the zone count, and the dashboard omits the date.

## 3. Data model

Primary keys are UUIDs and audit timestamps are UTC `timestamptz`. Calendar dates are SQL `DATE`; local clock values are stored apart from their IANA zone. Money is never stored as floating point. Mutable rows have `created_at` and `updated_at`; `trips` and `plan_items` also have an integer `version` for optimistic concurrency. Import receipts have only `created_at`.

### Entity relationship

```mermaid
erDiagram
    USER o|--o{ TRIP : created
    USER ||--o{ ACCOUNT : authenticates_with
    USER ||--o{ SESSION : has
    USER ||--o{ TRIP_VIEWER : accepts
    TRIP ||--o{ TRIP_VIEWER : shares
    TRIP ||--o{ PLAN_ITEM : contains
    TRIP ||--o{ TRIP_DAY_NOTE : annotates
    TRIP ||--o| TRIP_COVER : shows
    TRIP ||--o{ TRIP_CHAT_MESSAGE : records
    TRIP ||--o{ TRIP_PROPOSAL : stages
    TRIP_CHAT_MESSAGE o|--o{ TRIP_PROPOSAL : links
    USER o|--o{ TRIP_CHAT_MESSAGE : writes
    USER o|--o{ TRIP_PROPOSAL : creates
    USER ||--o| USER_GMAIL_CONNECTION : links
```

Columns are listed in the tables below; `usage_counts` stands alone. Flight fields are explicit `plan_items` columns; local times are never stored as UTC or copied into the generic date/time columns.

### Tables and constraints

#### Auth.js tables

`User`, `Account`, `Session` and `VerificationToken` use the Kysely adapter's default names and camel-case columns (`userId`, `sessionToken`). Do not rename them without a deliberate adapter mapping. `User` is the app's user identity; there is no profile table. A sign-in provider's subject is the stable identity (`Account.provider` and `providerAccountId`); email is normalized for invitation matching and is not a key. `User.email` is optional, because an account that signed in with WeChat, or with Apple while hiding its address, has none; it stays unique, and Postgres lets any number of accounts hold NULL. Such an account is never on the owner allowlist, cannot accept an email invitation and has no address to reply to. The Google, Apple and WeChat providers' `account()` callbacks return `{}`, so no access or refresh token is stored (see the [Auth.js provider reference](https://authjs.dev/reference/core/providers)). The app adds one column of its own, `User.theme` (see [User theme](#user-theme)); the adapter neither reads nor writes it.

#### `trips`

| Field | Type/constraint | Meaning |
|---|---|---|
| `id` | UUID PK | Trip identity. |
| `owner_user_id` | UUID FK `User.id`, nullable, `ON DELETE SET NULL` | The creator, who is an owner while allowlisted. Null once their account is deleted, after which the trip belongs to its owner grants. Account deletion settles each trip first, so a trip never loses its last owner (see [Deletion and retention](#deletion-and-retention)). |
| `title` | Text, required, trimmed, length 1–120 | User-facing title. |
| `destination` | Text, required, trimmed, length 1–160 | Human-readable destination; not a geocoded place ID. |
| `atlas_latitude`, `atlas_longitude`, `atlas_source` | Nullable `NUMERIC(8,5)` pair plus `catalog`/`owner` provenance; all present or all null; valid latitude/longitude bounds | One approximate globe point, set by an exact, unique catalog match or an owner edit. Never guessed for an ambiguous or unmatched destination. See [Atlas v1](atlas-v1.md). |
| `start_date`, `end_date` | SQL `DATE`, required, `start_date <= end_date`, at most 400 days including both ends (`MAX_TRIP_DAYS` in `src/shared/time.ts`, checked by the shared schemas) | Planned inclusive range. Metadata only: it never hides items. The limit bounds the trip page's one-tab-per-date strip. |
| `time_zone` | Text, required, valid IANA zone, at most 100 characters, stored in canonical spelling | Default zone for status, inherited item times and due dates. |
| `budget_amount`, `budget_currency` | Nullable `NUMERIC(18,4)` plus uppercase ISO 4217 code; both null or both set; 0 to 99999999999999.9999 | Optional trip budget. |
| `cover_hash`, `cover_width`, `cover_height` | Nullable text (64 lowercase hex characters) plus two integers 1–2048; all present or all null | The trip's cover (DASH-8): the SHA-256 of the stored full image and its size in pixels. The images are in `trip_covers`. |
| `version` | Integer, required, starts at 1 | Incremented on each trip edit and once per transaction that changes any child item. |
| `created_at`, `updated_at` | `timestamptz`, required | Audit and display metadata. |

A new trip or import starts at version 1 after its initial items. The single per-transaction increment lets a time-zone preview work against a consistent snapshot and stops a stale confirmation from overwriting concurrent edits, without hundreds of parent updates during a large import.

#### `trip_covers`

One row per trip with a cover (DASH-8): `trip_id` (primary key, FK `trips.id ON DELETE CASCADE`), `full_jpeg` and `small_jpeg` (`bytea`, each at most 1 MiB) and `created_at`. Only the cover service writes it, always in the same transaction as the `trips.cover_*` columns, and only the cover's `GET` reads the bytes, so trip and dashboard queries never load them.

#### `trip_day_notes`

Optional per-day headline and reminder note (`0017_trip_day_notes`, `PLAN-7`): composite primary key `(trip_id, local_date)` where `trip_id` references `trips.id ON DELETE CASCADE`, `local_date` is SQL `DATE`, `title` is nullable text (1–120 characters when non-null), `note` is nullable text (1–2,000 characters when non-null), and `updated_at` (`timestamptz`). Saving blank `title` and `note` deletes the row; every write bumps `trips.version` under the trip lock.

#### `trip_checklist_items`, `trip_ideas`, and `booking_reminder_log`

Added in `0018_trip_prep` (all cascade-delete cleanly on parent trip/user/item deletion):

- **`trip_checklist_items` (`PREP-1`–`PREP-3`):** `id` UUID PK, `trip_id` FK `trips(id) ON DELETE CASCADE`, `category` (`documents`, `clothing`, `tech`, `health`, `gear`, `pre_trip`, `other`, default `other`), `label` (1–200 chars), nullable `note` (1–500 chars), `packed` boolean (default `false`), `source` (`manual` or `ai`, default `manual`), `sort_order` integer (default `0`), `created_at`, `updated_at`. Indexed on `(trip_id, category, sort_order, created_at)`. Cap: 200 items per trip.
- **`trip_ideas` (`IDEA-1`–`IDEA-2`, `IDEA-4`):** `id` UUID PK, `trip_id` FK `trips(id) ON DELETE CASCADE`, `type` (`lodging`, `transport`, `meal`, `activity`, `other` — never `flight`), `title` (1–200 chars), nullable `location` (1–500 chars), nullable `notes` (1–5,000 chars), `links` JSONB (same validator as `plan_items`), `estimated_amount` `NUMERIC(14,2) NULL` and `estimated_currency` `CHAR(3) NULL` (both null or both set, amount >= 0), `source` (`manual` or `ai`), `created_at`, `updated_at`. Indexed on `(trip_id, created_at)`. Cap: 100 ideas per trip.
- **`trip_idea_stars` (`0019_idea_stars`, `IDEA-4`):** `idea_id` UUID FK `trip_ideas(id) ON DELETE CASCADE`, `user_id` UUID FK `"User"(id) ON DELETE CASCADE`, `created_at` `timestamptz`, composite PK `(idea_id, user_id)`, and index `trip_idea_stars_user_id_idx` on `(user_id)`. `listIdeas` aggregates `star_count` and caller `starred_by_me` in a single query without exposing other users' IDs or emails.
- **`booking_reminder_log` (`BOOK-6`):** `id` UUID PK, `user_id` FK `"User"(id) ON DELETE CASCADE`, `item_id` FK `plan_items(id) ON DELETE CASCADE`, `due_date` SQL `DATE`, `kind` (`upcoming`, `due_today`, `overdue`), `sent_at` `timestamptz`. Unique index on `(user_id, item_id, due_date, kind)`.
- **`"User"` reminder preferences (`BOOK-5`):** `booking_reminders_enabled` boolean (`default false`) and `reminder_lead_days` integer (`default 3`, checked in `(1, 3, 7)`).
- **`plan_items` paid spend & confirmation ref (`BUDGET-8`, `GMAIL-6`, `BUDGET-11`):** `paid_amount` `NUMERIC(14,2) NULL`, `paid_currency` `CHAR(3) NULL`, `paid_date` `DATE NULL` (all three null or all three set; `paid_amount >= 0`), `paid_by_user_id` `UUID NULL REFERENCES "User"(id) ON DELETE SET NULL`, and `confirmation_ref` `TEXT NULL` (`1..80` chars when non-null). Duplicating an item or clearing `paidPrice` clears `paid_by_user_id`; duplicating clears all paid/confirmation columns; AI tools never accept `paidPrice` and accept `confirmationRef` only alongside server-verified `emailEvidence`.
- **`trip_expenses` (`0023_trip_expenses`, `BUDGET-11`):** `id` UUID PK, `trip_id` FK `trips(id) ON DELETE CASCADE`, `title` (1–160 chars), `category` (`transport`, `food`, `lodging`, `activity`, `shopping`, `other`), `amount` `NUMERIC(14,2) CHECK (amount >= 0)`, `currency` text, `expense_date` text (`YYYY-MM-DD`), `paid_by_user_id` `UUID NULL REFERENCES "User"(id) ON DELETE SET NULL`, `notes` nullable text (<= 500 chars), `created_at`, `updated_at`, `deleted_at` nullable `timestamptz`. Partial index `trip_expenses_trip_live_idx` on `(trip_id, expense_date DESC) WHERE deleted_at IS NULL`.

#### `import_receipts`

Retained historical idempotency table from the removed v1 import flow. One row per unique `(owner_user_id, idempotency_key)`, with `trip_id` (FK `trips.id ON DELETE SET NULL`), `payload_hash` and `created_at`; `owner_user_id` references `User.id ON DELETE CASCADE`. Trip deletion clears `trip_id` and `payload_hash` ([Deletion and retention](#deletion-and-retention)), and rows hold no trip content.

#### `trip_viewers`

Every person a trip is shared with, whatever their role, so the table keeps its first name. The trip's creator is never a row here.

One row per `(trip_id, invitee_email_normalized)`, so a trip has at most one current grant per email. Entries made by link have no address, so any number of them can coexist (NULLs never collide). A user may own one trip and view another; role is per trip.

| Field | Type/constraint | Meaning |
|---|---|---|
| `id`, `trip_id` | UUID PK, UUID FK `trips.id ON DELETE CASCADE` | Invitation/grant identity and parent trip. |
| `invitee_email_normalized` | Nullable text | The address as typed, trimmed and lowercased (checked by a constraint); the Share dialog shows it. Null for an invitation by link. People are matched by `emailKey` instead (see [Sharing and invitations](#sharing-and-invitations)), so this column is not the match key. |
| `label` | Nullable text, 1 to 80 characters, trimmed | What the owner called someone invited by link; shown only to owners. A check requires exactly one of this and the address. |
| `viewer_user_id` | Nullable UUID FK `User.id ON DELETE CASCADE` | Set only on acceptance. |
| `role` | `viewer` (default), `editor` or `owner`; checked | What the person may do once accepted (see [Roles](#roles)). Changing it applies on their next request; a new link sets the role chosen with it. |
| `status` | `pending`, `accepted` or `revoked` | `expired` is derived: `pending` with `expires_at <= now()`. No cron. |
| `invitation_token_hash` | Nullable bytes, unique while non-null | SHA-256 of a random 256-bit token. |
| `expires_at` | `timestamptz`, required while pending | Seven days from issue. |
| `accepted_at`, `revoked_at` | Nullable `timestamptz` | Lifecycle timestamps. |
| `created_at`, `updated_at` | `timestamptz` | Audit metadata. |

Check constraints: pending requires token hash and expiry; accepted requires viewer and accepted time; revoked clears the token hash and never authorizes reads. An accepted grant keeps its hash so the bound account can reopen the link; it cannot bind a second account. Reissuing a pending, expired or revoked row rotates the hash and expiry in place, which invalidates the old link; reissuing a revoked row also clears the viewer binding and timestamps. An accepted grant must be revoked before it can be reissued.

#### `plan_items`

One table holds itinerary items and the booking list; there is no `booking_tasks` table. The booking list is the items with `booking_status = 'needs_booking'`.

| Field group | Fields and rules |
|---|---|
| Identity | `id` UUID PK; `trip_id` FK `ON DELETE CASCADE`; `version` integer. |
| Content | `type` enum `flight`, `lodging`, `transport`, `meal`, `activity`, `other`; trimmed `title` 1–200 characters; nullable `location` (up to 500) and `notes` (up to 5,000); `links` JSON array of at most 20 `{label,url}` entries (label up to 80, URL up to 2,048, `http` or `https`). |
| Map pin | `map_url TEXT NULL` (https, at most 2,048 characters after normalization, separate from `links`); `latitude NUMERIC(8,5) NULL` and `longitude NUMERIC(8,5) NULL`, both null or both set, range-checked, and allowed only with a `map_url`. `pin_source TEXT NULL`: `lookup` for an automatic pin (MAP-2), only with a map link and coordinates (`plan_items_pin_source`); null for a link a person saved or chose. Only the server sets coordinates, as described in [Map links and pins](#map-links-and-pins). A flight's airport pin is derived at read time and not stored. |
| Provenance | `source` enum `ai` or `manual`, set by the server. It is not a booking state. `reviewed_at timestamptz NULL`: when a person marked an AI draft reviewed (CHAT-5), allowed only on an `ai` item (`plan_items_review_ai`); an AI edit to the item clears it. `person_edited_at timestamptz NULL`: when a person first changed an AI item, for the usage count `ai_item_first_edited`; allowed only on an `ai` item (`plan_items_person_edited_ai`) and never set by AI edits or on a copy. `is_copy boolean NOT NULL DEFAULT false`: made with Duplicate (PLAN-3); a copy keeps the original's `source`, price and pin provenance and review, but the usage counts leave it out. |
| Non-flight schedule | `local_date DATE NULL`, `local_time TIME NULL`, `time_zone TEXT NULL` (null inherits the trip zone; at most 100 characters), `time_disambiguation` (`earlier`/`later`), `duration_minutes INTEGER NULL` (1 to 20,160 minutes). A time requires a date. Flight rows cannot use these columns. |
| Flight schedule | `planned_departure_date DATE NULL` (trip zone, placeholder only); nullable `airline` (up to 120 characters) and `flight_number` (up to 24); for each endpoint, `departure_`/`arrival_` plus `airport_code` (3–4 uppercase alphanumeric), `local_datetime` (`TIMESTAMP WITHOUT TIME ZONE`), `time_zone` (IANA) and `disambiguation` (`earlier`/`later`). A supplied local date-time requires its zone. An exact departure date-time excludes the placeholder date. When both endpoints are present, the arrival instant must follow departure. **Booked** requires both airport codes, both local date-times and both zones (FLIGHT-2). |
| Booking | `booking_status` enum `not_required`, `needs_booking`, `booked`. Flights are `needs_booking` or `booked`. `booking_due_date DATE NULL` only while `needs_booking`; marking booked clears it. |
| Planned cost | `planned_amount NUMERIC(18,4) NULL`, `planned_currency TEXT NULL`, `price_label` (`estimate` or `quote`), `price_source` (`ai` or `owner`). Amount and currency are both set or both null; label and source are null exactly when there is no price. Rules are in [Money](#money). |
| Soft delete | `deleted_at timestamptz NULL`. Every read, total, booking list, cap count and dashboard aggregate excludes deleted rows. Rows deleted more than 10 minutes ago are purged inside every item write (create, update, delete, restore, duplicate). Trip deletion still cascades immediately. |
| Timestamps | `created_at`, `updated_at`. Creation time breaks ordering ties. |

Check constraints cover: amount/currency/label/source pairing; nonnegative amount; `local_time` implies `local_date`; due date requires `needs_booking`; flights cannot be `not_required`; booked-flight completeness; flight and non-flight schedule columns do not mix; no placeholder date with an exact departure; a local date-time requires its zone. The domain service validates IANA zones, DST choices and arrival-after-departure, which a check constraint cannot.

Limits: 250 items per trip (including flight segments) and 20 links per item. Manual create, duplicate, restore, AI direct-apply, and proposal apply all enforce the item cap under a lock on the parent trip row; shared validation applies the same field and link limits to manual and AI-drafted data. The 1 MiB request limit is the aggregate ceiling.

#### `trip_chat_messages` and `trip_proposals`

Persisted per-trip in-app AI planner conversations and staged proposals (migration `0015_ai_chat`; see [In-App AI Planner](#in-app-ai-planner)).

| Table | Fields and rules |
|---|---|
| `trip_chat_messages` | `id` UUID PK, `trip_id` FK `trips.id ON DELETE CASCADE`, `user_id` FK `"User".id ON DELETE SET NULL`, `role` (`user` or `assistant`, checked), `content` text (at most 20,000 characters, checked), `metadata_json` JSONB (compact UI metadata: direct-change Undo receipts or proposal ID links — never secrets), `created_at` `timestamptz`. Indexed on `(trip_id, created_at, id)`. |
| `trip_proposals` | `id` UUID PK, `trip_id` FK `trips.id ON DELETE CASCADE`, `created_by_user_id` FK `"User".id ON DELETE SET NULL`, `message_id` FK `trip_chat_messages.id ON DELETE SET NULL`, `status` (`pending` default, `applied`, or `discarded`, checked), `summary` text (at most 300 characters, checked), `ops_json` JSONB (array of validated ops with stable `opId`, `opStatus`, and `baseVersion` for `update`/`delete`), `created_at`, `resolved_at`. Indexed on `(trip_id, status, created_at)`. |
| `trip_ai_runs` | `id` UUID PK, `trip_id` FK `trips.id ON DELETE CASCADE`, `user_id` FK `"User".id ON DELETE SET NULL`, `user_message_id` / `assistant_message_id` FKs `trip_chat_messages.id ON DELETE SET NULL`, `status` (`running`, `completed`, `failed`, `cancelled`, checked), privacy-safe `current_step`, `current_detail`, `gmail_used`, `error_message`, `started_at`, `updated_at`, `finished_at`. Partial unique index `trip_ai_runs_one_running_per_trip` (`WHERE status = 'running'`) enforces single-run concurrency; `(trip_id, started_at DESC)` indexes history. |
| `user_trip_drafts` | `user_id` UUID PK FK `"User".id ON DELETE CASCADE`, `state_json` JSONB (`PersistedNewTripDraft`), `gmail_used`, `updated_at`. Persists the owner's active `/trips/new` form, `touchedFields`, `proposedDetails`, draft items, and messages cleanly away from shared `trips` rows. |
| `draft_ai_runs` | `id` UUID PK, `user_id` UUID FK `"User".id ON DELETE CASCADE`, `status` (`running`, `completed`, `failed`, `cancelled`, checked), privacy-safe `current_step`, `current_detail`, `gmail_used`, `error_message`, `started_at`, `updated_at`, `finished_at`. Partial unique index `draft_ai_runs_one_running_per_user` (`WHERE status = 'running'`) enforces single-run concurrency; `(user_id, started_at DESC)` indexes history. |

#### `user_gmail_connections`

Per-user read-only Gmail OAuth connection (`0016_gmail_connections`, `GMAIL-1`–`GMAIL-2`): `user_id` UUID PK referencing `"User".id ON DELETE CASCADE`, `gmail_email` text (3–320 characters, checked), `access_token_enc` text (AES-256-GCM ciphertext, `v1:<iv_b64>:<tag_b64>:<ct_b64>`, or empty string when expired), `refresh_token_enc` text (AES-256-GCM ciphertext), `access_expires_at` `timestamptz`, `status` (`active` default or `expired`, checked), `connected_at` `timestamptz`, `last_used_at` `timestamptz`. Raw email bodies are never stored.

#### `trip_exchange_rates`

Per-trip display-only currency exchange rates (`0022_trip_fx_rates`, `BUDGET-10`): PK `(trip_id, from_currency, to_currency)` (`trip_id` FK `trips.id ON DELETE CASCADE`, `from_currency <> to_currency` checked), `rate NUMERIC(18,8) CHECK (rate > 0)` (`1 from_currency = rate to_currency`), `source` (`manual` or `reference`, checked), `fetched_at timestamptz NULL`, `updated_at timestamptz`. Stored `plan_items` prices are never rewritten.

#### `usage_counts`

Daily usage totals, added by migration `0003_usage_counts`: `day DATE` (the database's `current_date`), `name TEXT` (lower_snake_case, at most 64 characters, checked), `count BIGINT` (at least 0), primary key `(day, name)`. No foreign keys and no user, trip, item or content columns, so trip and account deletion leave it untouched and it needs no retention rule. Names and counting rules are in [Pilot counts](#pilot-counts).

### Indexes

- `trips(owner_user_id, start_date)` for the owner dashboard.
- Unique `import_receipts(owner_user_id, idempotency_key)`; `import_receipts(trip_id)` for deletion (retained for historical rows).
- `trip_viewers(viewer_user_id, status, trip_id)` for accepted shared trips and role lookups.
- Unique `trip_viewers(trip_id, invitee_email_normalized)`; unique token hash where non-null.
- `plan_items(trip_id, local_date, created_at)` for timeline sections.
- Partial `plan_items(trip_id, booking_due_date)` where `booking_status = 'needs_booking'` and a due date exists.
- `plan_items(trip_id, created_at)` for stable ordering of undated items.
- `trip_chat_messages(trip_id, created_at, id)` for loading a trip's latest chat history.
- `trip_proposals(trip_id, status, created_at)` for loading pending proposals on a trip.
- Partial unique `trip_ai_runs(trip_id)` where `status = 'running'`, plus `trip_ai_runs(trip_id, started_at DESC)`.

Flight sort instants are computed in the domain layer, not materialized.

### Migrations

Migrations are TypeScript modules of raw SQL in `db/migrations`, listed explicitly in a static Kysely migration provider (`db/migrate.ts`) so every runtime sees the same set:

- `0001_initial`: Auth.js tables and the app tables `trips`, `trip_viewers`, `plan_items` (including `map_url`, coordinates, `price_source` and `deleted_at`) and `import_receipts`, with their constraints and indexes.
- `0002_import_v1_limits`: widens trip and item IANA zones to 100 characters, airline to 120, flight number to 24, and airport codes to 3–4 uppercase alphanumeric characters.
- `0003_usage_counts`: the usage counts table.
- `0004_member_roles`: adds `trip_viewers.role` (`viewer`, `editor` or `owner`, default `viewer`, so every existing entry stays a viewer).
- `0005_creator_may_leave`: makes `trips.owner_user_id` nullable and its foreign key `ON DELETE SET NULL`, so deleting a creator's account no longer deletes trips other owners keep. It has no rollback: restoring `NOT NULL` would mean deleting or reassigning those trips.
- `0006_accounts_without_email`: makes `User.email` nullable. It has no rollback: restoring `NOT NULL` would mean inventing an address for each such account.
- `0007_link_invitations`: makes `trip_viewers.invitee_email_normalized` nullable, adds `label`, and requires exactly one of the two. It has no rollback: dropping the column would delete the link entries.
- `0008_ai_connector`: historical migration for the removed external MCP OAuth tables (dropped in `0015_ai_chat`).
- `0009_item_review`: adds `plan_items.reviewed_at` and its check. The rollback drops both, which turns reviewed drafts back into drafts.
- `0010_auto_pins`: adds `plan_items.pin_source` and its check. The rollback drops both; automatic pins then read as saved links.
- `0011_person_edited`: adds `plan_items.person_edited_at` and its check. The rollback drops both, losing only that usage detail.
- `0012_item_copies`: adds `plan_items.is_copy`, false for existing rows. The rollback drops it, losing only that usage detail.
- `0013_trip_covers`: adds `trips.cover_hash`, `cover_width` and `cover_height` with their check, and the `trip_covers` table. It has no rollback: dropping them would delete every cover.
- `0014_user_theme`: adds `"User".theme TEXT NOT NULL DEFAULT 'instrument'` with a check that it is `paper`, `instrument` or `archipelago`, so every existing account starts on Instrument. The rollback drops the column, losing only the choice.
- `0015_ai_chat`: creates `trip_chat_messages` and `trip_proposals` with their constraints and indexes, and drops the four legacy `oauth_*` tables (`oauth_tokens`, `oauth_codes`, `oauth_grants`, `oauth_clients`). Its `down()` drops `trip_proposals` and `trip_chat_messages` and recreates the four `oauth_*` tables.
- `0016_gmail_connections`: creates `user_gmail_connections` (PK `user_id` referencing `"User"(id) on delete cascade`) for AES-256-GCM encrypted read-only Gmail tokens. Its `down()` drops `user_gmail_connections`.
- `0017_trip_day_notes`: creates `trip_day_notes` (PK `(trip_id, local_date)`, FK `trips(id) on delete cascade`, length checks on `title` 1–120 and `note` 1–2,000). Its `down()` drops `trip_day_notes`.
- `0018_trip_prep`: creates `trip_checklist_items`, `trip_ideas`, and `booking_reminder_log`; adds `paid_amount`, `paid_currency`, `paid_date`, and `confirmation_ref` (with paired/nonneg/length checks) to `plan_items`; adds `booking_reminders_enabled` and `reminder_lead_days` (`1|3|7`) to `"User"`. Its `down()` reverses all tables, columns, and constraints cleanly.
- `0019_idea_stars`: creates `trip_idea_stars` with composite PK `(idea_id, user_id)` (FKs to `trip_ideas(id)` and `"User"(id)` `ON DELETE CASCADE`) and index `trip_idea_stars_user_id_idx`. Its `down()` drops `trip_idea_stars`.
- `0020_ai_background_runs`: creates `trip_ai_runs` with partial unique index `trip_ai_runs_one_running_per_trip` (`WHERE status = 'running'`) and `trip_ai_runs_trip_started_idx`. Its `down()` drops `trip_ai_runs`.
- `0021_draft_ai_runs`: creates `user_trip_drafts` and `draft_ai_runs` (with partial unique index `draft_ai_runs_one_running_per_user` and `draft_ai_runs_user_started_idx`) for persisted `/trips/new` drafts and detached draft background AI runs (`CHAT-10`). Its `down()` drops `draft_ai_runs` and `user_trip_drafts`.
- `0022_trip_fx_rates`: creates `trip_exchange_rates` (composite PK `(trip_id, from_currency, to_currency)`, FK `trips(id) on delete cascade`, positive rate and distinct-currency checks) for per-trip display-only FX conversion (`BUDGET-10`). Its `down()` drops `trip_exchange_rates`.
- `0023_trip_expenses`: adds `plan_items.paid_by_user_id` (`ON DELETE SET NULL`) and creates `trip_expenses` (`ON DELETE CASCADE` on `trips`, `ON DELETE SET NULL` on `"User"`) with `trip_expenses_trip_live_idx` (`BUDGET-11`). Its `down()` reverses both cleanly.

Deployment runs `npm run db:migrate` with a schema-owner credential (`MIGRATION_DATABASE_URL`); the runtime credential cannot run DDL. Migrating on `npm run dev` is for local development only. Take a provider snapshot before a production migration. Write a rollback only when it cannot destroy user data; otherwise use a forward corrective migration. Never seed production trips.

### Deletion and retention

- **Trip deletion** is for owners (including co-owners) and transactional: lock the trip and any legacy import receipts, clear any receipt links, then delete the trip. Items, `trip_day_notes`, viewer rows, the cover, `trip_chat_messages`, and `trip_proposals` cascade. The trip disappears from every member's queries at once. There is no undo.
- **Item deletion** is a soft delete with a 10-minute restore (TRIP-8); see `plan_items`.
- **Account deletion** (ACCESS-10) settles each trip the user owns, then deletes the `User` row, all in one transaction. The transaction first locks the user's own `User` row and then the trips. Creating a trip for that user (through its foreign key) and making someone an owner (an explicit share lock on their row) both conflict with that lock, so a trip can't be created for, or ownership handed to, an account that is being deleted, and a deletion waits for what is already in flight. A trip the user owns is one they created (`owner_user_id`) or hold an accepted owner grant on. The people it is shared with are its accepted grants other than the user's, one per account at their highest role, ordered owners, then editors, then viewers, earliest `accepted_at` first, then by id. A trip with another owner staying (an accepted owner grant, or its creator while allowlisted) is left alone; the dialog sends `keep` for it, which is refused with 409 if no other owner remains by then, never turned into a delete. A trip with no other owner but other accepted people needs a decision: `transfer` promotes the chosen person's grant to owner, `delete` deletes it, and with neither the request fails with 409 `account_decision_needed` and nothing changes. A trip with no other accepted person is deleted. A `delete` decision is also accepted for any other trip the user owns, and deletes it with the trip-deletion effects, so for everyone it is shared with. The `User` row's cascades then remove sessions, accounts, `user_gmail_connections`, the user's grants on other people's trips, and set `owner_user_id`, `trip_chat_messages.user_id`, and `trip_proposals.created_by_user_id` to null on any trips that stay.
- **Backups** are the owner's: a `pg_dump` taken with the container setup (see the README), or a managed provider's retention window, keeps deleted rows until that backup is deleted or expires. "Delete" means removed from the live app at once. Tell the people you share a trip with how long you keep backups.
- There is no audit-history table. `created_at`/`updated_at`, Auth.js sessions and provider logs are enough for debugging.

## 4. API and interfaces

### API conventions

All routes are same-origin HTTPS Route Handlers built on `route()` in `server/core/http/route.ts`. It checks `Origin` against `APP_ORIGIN` on every state-changing method first (missing or mismatched is 403, even without a session), then resolves the session (401 without one) and applies `requireOwnerAccount` when a route is owner-only, enforces the 1 MiB limit on the raw UTF-8 body bytes before parsing (not only on `Content-Length`; hosting ingress needs a compatible cap), validates the body, maps errors to the stable body below and marks every response `Cache-Control: private, no-store`. The one body that isn't JSON is the trip cover's `multipart/form-data` upload, which its route reads with `readForm` under the same limit. `POST /api/invitations/stage` is the one route without a session that takes input; it uses `publicRoute()`, which keeps every other rule. `GET /api/health` also needs no session but takes no input and returns only up or down.

```json
{
  "error": {
    "code": "validation_error",
    "message": "Correct the highlighted fields.",
    "fields": [{ "path": "items[2].flightDetails.departure.timeZone", "code": "invalid_time_zone", "message": "Enter a valid IANA time zone." }]
  }
}
```

Responses never include SQL, stack traces, session or invitation tokens, or other users' identifiers.

### Endpoint summary

"Owner" means an owner of that trip (its creator while allowlisted, or someone given the owner role); "editor" means an owner or an editor. A trip the caller cannot read returns 404; a caller who can read it but lacks the role gets 403. See [Roles](#roles).

| Endpoint | Purpose/input | Authorization and behavior |
|---|---|---|
| `GET /api/trips` | Dashboard data. | Signed-in user. Owned trips (while allowlisted) plus accepted shared trips, each with `role`. |
| `GET /api/atlas/places?q=...` | Catalog search: 2–160-character query, at most ten results. | Allowlisted owner, or an editor or owner of some trip. No trip data; no external geocoder. |
| `POST /api/places/resolve` | `{ "location": "...", "destination": "..." }`; returns `{ candidates, suggestedIndex }` with at most three labeled coordinate candidates and a nullable suggested index. | Allowlisted owner, or an editor or owner of some trip. Sends only those two fields to Geoapify when configured; no database write, bounded timeout, and no logging of query or result. |
| `POST /api/routes/legs` | `{ "mode": "drive" \| "walk", "legs": [{ "from": [lat, lon], "to": [lat, lon] }] }` (1–25 legs, `routeLegsPostSchema`). | Any signed-in user (same-origin + `60/min` per-user rate limit, `private, no-store`). Rounds legs to 4 decimals (`roundRouteCoord`), short-circuits `< 0.03 km` / `> 250 km`, and resolves concurrently (max 5 in flight, or 1 req/s paced on default public OSM servers) via 24h positive / 30s negative server LRU cache -> Geoapify, custom `ROUTING_BASE_URL`, or public `routing.openstreetmap.de` car/foot servers, falling back to straight geometry on errors. |
| `POST /api/trips` | Title, destination, inclusive dates, IANA zone, optional budget. | Allowlisted owner. Creates an empty trip; an exact, unique catalog match sets the globe point. |
| `GET /api/trips/{tripId}` | Trip, items, day notes, and totals. | Any role. |
| `PUT /api/trips/{tripId}/days/{date}` | Full replacement `{ "title"?: string \| null, "note"?: string \| null }` (`dayNoteInputSchema`, `PLAN-7`; omitted fields clear to `null`). | Editor. Validates `isDate(date)` and that `date` is inside `[startDate, endDate]` or has a live item on the trip (422 otherwise), upserts or deletes (when both blank/null) under trip lock, bumps `trips.version`, returns `TripDayNoteDTO`. |
| `PUT /api/trips/{tripId}/exchange-rates` | `{ "rates": [{ "fromCurrency", "toCurrency", "rate" }] }` (1–30 distinct pairs, positive decimal up to 10 fractional digits, `exchangeRatesPutSchema`). | Owner (`editor` and `viewer` get `403`; `422` when trip has no budget; `BUDGET-10`). Validates `toCurrency === trip.budget_currency`, upserts `source = 'manual'`, bumps `trips.version`, returns `{ exchangeRates, convertedBudgetComparison }`. |
| `DELETE /api/trips/{tripId}/exchange-rates/{fromCurrency}` | Path param ISO 4217 currency code (`422` if invalid). | Owner (`BUDGET-10`). Removes saved rate for `fromCurrency`, bumps `trips.version` if deleted, returns `{ exchangeRates, convertedBudgetComparison }`. |
| `POST /api/trips/{tripId}/exchange-rates/refresh` | Optional `{ "currencies"?: string[], "overwriteManual"?: boolean }` (`exchangeRatesRefreshSchema`, `optionalBody: true`). | Owner (`20/min` per-user rate limit; `422` when trip has no budget; `BUDGET-10`). Resolves reference rates outside any DB lock via `fx.service.ts` (sending only 3-letter ISO currency codes), preserves manual rates when `overwriteManual === false`, upserts found rates (`source = 'reference'`), bumps `trips.version` if changed, returns `{ exchangeRates, convertedBudgetComparison, updatedCurrencies, unavailableCurrencies }`. |
| `POST /api/trips/{tripId}/expenses` | `{ title, category, amount, currency, expenseDate, paidByUserId?, notes? }` (`createExpenseSchema`, `BUDGET-11`). | Editor (`viewer` gets `403`, stranger `404`). Validates `paidByUserId` against active trip members (`422` otherwise), inserts `trip_expenses`, bumps `trips.version`, returns `201` `TripExpenseDTO`. |
| `PATCH` / `DELETE /api/trips/{tripId}/expenses/{expenseId}` | Partial `updateExpenseSchema` on `PATCH`; empty body on `DELETE`. | Editor. Scoped to `tripId` (`404` otherwise), validates `paidByUserId` on `PATCH`, soft-deletes on `DELETE`, bumps `trips.version`. |
| `POST /api/trips/{tripId}/checklist` | Single item or `{ "items": [...] }` batch of 1–40 (`PREP-1`–`PREP-2`). | Editor. Enforces `MAX_CHECKLIST_ITEMS = 200` under trip lock (422 if exceeded), bumps `trips.version`, returns `201` `{ items: ChecklistItemDTO[] }`. |
| `PATCH` / `DELETE /api/trips/{tripId}/checklist/{itemId}` | Toggle `packed` or edit `label`/`category`/`note`/`sortOrder`; delete item. | Editor. Scoped `WHERE id = itemId AND trip_id = tripId` (404 otherwise), bumps `trips.version`. |
| `POST /api/trips/{tripId}/ideas` | Candidate non-flight idea (`IDEA-1`–`IDEA-2`). | Editor. Enforces `MAX_TRIP_IDEAS = 100` under trip lock (422 if exceeded), bumps `trips.version`, returns `201` `TripIdeaDTO`. |
| `PATCH` / `DELETE /api/trips/{tripId}/ideas/{ideaId}` | Edit or delete candidate idea. | Editor. Scoped to `tripId` (404 otherwise), bumps `trips.version`. |
| `POST /api/trips/{tripId}/ideas/{ideaId}/promote` | Optional `{ localDate?, localTime?, durationMinutes?, bookingStatus? }`. | Editor. Atomically creates live `plan_items` row under trip lock (enforcing `ITEM_CAP = 250`), extracting `mapUrl` and coordinates (`pin_source = null`) if `idea.links` contains a recognized map link (`IDEA-3`), deletes idea, bumps `trips.version`, triggers `MAP-2` auto-pin after commit only when unlinked, returns `201` `{ item, deletedIdeaId }`. |
| `POST /api/trips/{tripId}/ideas/{ideaId}/star` | Optional `{ starred?: boolean }` (empty body allowed; `IDEA-4`). | Editor (`viewer` gets `403`, cross-trip/missing gets `404`). Toggles or idempotently sets `(idea_id, actor.userId)` in `trip_idea_stars`, counting only active trip editors/owners, bumps `trips.version` when changed, returns `{ ideaId, starCount, starredByMe }`. |
| `POST /api/trips/{tripId}/duplicate-places` | `{ title, destination, startDate, endDate, timeZone, destinationMode?, includeIdeas?, includeNotes? }` (`DASH-9`). | Allowlisted owner with `requireTripRead` on source trip (`403` non-allowlisted, `404` unreadable). Atomically creates clean trip with deduplicated non-flight places and recognized public map links in `ideas` (up to 100) or undated `itinerary` items (up to 250), stripping flights, dates, prices, paid spend, booking states/due dates, confirmation refs, non-map web links, Gmail links (`mail.google.com`), covers, shares, day notes, chat, and notes by default; returns `201` `{ trip, copiedCount, destinationMode }`. |
| `GET` / `PATCH /api/account/preferences` | `{ bookingRemindersEnabled?, reminderLeadDays?: 1 \| 3 \| 7 }` (`BOOK-5`). | Signed-in user (same-origin on `PATCH`). Returns `AccountPreferencesDTO` (`{ bookingRemindersEnabled, reminderLeadDays, emailAvailable, mailConfigured }`). |
| `POST /api/internal/reminders/run` | None; `Authorization: Bearer <REMINDER_CRON_SECRET>` (`BOOK-6`). | Constant-time SHA-256 token check (`401` on mismatch, `503` when secret or SMTP unconfigured). Runs `runBookingReminderSweep(db)` and returns `200` `{ usersEmailed, itemsReminded, failed }` with `private, no-store`. Also runnable via `npm run reminders:send`. |
| `GET /api/trips/{tripId}/calendar.ics` | Optional `?day=YYYY-MM-DD` (422 if invalid). | Any role (`requireTripRead`, `TRIP-12`). Returns RFC 5545 `text/calendar; charset=utf-8` attachment with `Cache-Control: private, no-store`. |
| `GET /api/trips/{tripId}/revision` | `{ "revision": "12.editor" }`: the trip's `version` and the caller's role (`src/shared/revision.ts`, the same string the page was rendered with). | Any role; 404 like the trip. Asked every 3 s by an open trip or event page (TRIP-11). |
| `GET /api/dashboard/revision` | `{ "revision": "…" }`: a short hash of every visible trip's id, `version` and the caller's role; `DashboardDTO.revision` carries the rendered value. | Signed-in user. Asked every 3 s by the open dashboard. |
| `POST /api/trips/{tripId}/time-zone-preview` | `{ "timeZone": "...", "expectedVersion": 4 }`. | Owner. Read-only impact list (see [Time zones](#time-zones)). |
| `PATCH /api/trips/{tripId}` | Trip fields and `expectedVersion`. Optional `atlasLocation`: omitted (no point edit), `{latitude,longitude}` (owner point) or `null` (clear). A zone change adds `confirmTimeZoneImpact: true` and `timeDisambiguationByItem`. | Owner. A destination edit rematches catalog points, keeps an owner-set point with an editor warning, and yields to an explicit `atlasLocation`. A zone change applies in one transaction, rejecting DST gaps (with item paths) and unresolved overlaps, and bumps the version of each affected item. |
| `PATCH /api/trips/{tripId}/fields` | `{ "changes": {…}, "base": {…} }` with keys from `TRIP_FIELDS` (`title`, `destination`, `startDate`, `endDate`, `timeZone`, `budget`, `atlasLocation`); a zone change adds `confirmTimeZoneImpact: true` and `timeDisambiguationByItem`. | Owner. A field-level save from the trip details (see [Field-level saves](#field-level-saves)). Each changed field must still equal its `base` value, or the save is 409 `field_conflict` with a field error per path; the trip `version` is not checked, so an event edit meanwhile is no clash. The merged trip passes `tripFieldsSchema` and the same rules as the full `PATCH` (destination rematch, explicit point, zone change). |
| `DELETE /api/trips/{tripId}` | `{ "confirm": true, "expectedVersion": 4 }`. | Owner. See [Deletion and retention](#deletion-and-retention). |
| `PUT /api/trips/{tripId}/cover` | `multipart/form-data` with JPEG parts `full` and `small` and a text part `base`: the cover `version` the change started from, empty for none (DASH-8). Returns `TripSummaryDTO`. | Owner. See [Trip cover](#trip-cover): both parts are checked and stripped of metadata, then stored under the trip lock with one version bump. 409 `field_conflict` (path `cover`) when the cover changed meanwhile; 400 without the three parts, 413 over 1 MiB, 422 for an image it refuses; nothing is written in any of these cases. |
| `DELETE /api/trips/{tripId}/cover` | `{ "base": "<version>" }`. Returns `TripSummaryDTO`. | Owner. Removes the cover and bumps the version; 409 `field_conflict` when the cover isn't `base` any more; with no cover and an empty `base`, nothing changes. |
| `GET /api/trips/{tripId}/cover?size=full\|small` | The stored JPEG (`small` when `size` is anything else). | Any role; 404 like the trip, or when it has no cover. `image/jpeg`, `private, no-store`. |
| `POST /api/trips/{tripId}/items` | New item or flight segment, including `mapUrl`, `plannedPrice` and `bookingStatus`. | Editor. `source` forced to `manual`; trip lock and 250-item cap. |
| `POST /api/trips/{tripId}/items/review` | `{ "items": [{ "id": "…", "expectedVersion": 3 }], "reviewed": true }`: 1 to 250 distinct events; `reviewed: false` undoes it (CHAT-5). Returns the events as `PlanItemDTO[]`. | Editor. One transaction under the trip lock: every event must be a live item of this trip (404), at its `expectedVersion` (409) and an AI item (422 `not_ai_draft`), or nothing changes. Events already in the asked-for state are left alone; the trip version moves once if any changed. |
| `POST /api/trips/{tripId}/items/{itemId}/duplicate` | Source item's `expectedVersion`. | Editor. Trip lock and cap. Copies content and provenance with a new ID, marks it `is_copy`, clears the due date, and turns `booked` into `needs_booking`. |
| `PATCH /api/trips/{tripId}/items/{itemId}` | Item fields and `expectedVersion`; `confirmTypeChange: true` to switch to or from flight; optional `confirmPrice: true`. | Editor; the item must belong to the trip. A confirmed type change clears incompatible schedule fields, and a `not_required` item becoming a flight becomes `needs_booking`. |
| `PATCH /api/trips/{tripId}/items/{itemId}/fields` | `{ "changes": {…}, "base": {…} }` with keys from `ITEM_FIELDS` (the item form's top-level keys); `confirmTypeChange` and `confirmPrice` as for the full edit. | Editor. A field-level save from the event view. The same `base` rule and 409 `field_conflict`; the merged item passes `itemInputSchema`, `scheduleErrors`, `toValues` and the type-change confirmation, counts like a full edit and looks up a new place name for a pin. |
| `DELETE /api/trips/{tripId}/items/{itemId}` | `{ "expectedVersion": 2 }`. | Editor. Sets `deleted_at` and bumps the trip version. |
| `PATCH /api/trips/{tripId}/items/{itemId}/notes` | `{ "notes": string \| null, "expectedVersion": 3, "baseNotes": string \| null }` (TRIP-10; `baseNotes` optional). | Editor. Stores trimmed notes only (blank is null, at most 5,000 characters) with the same lock and purge rules as a full edit. A stale `expectedVersion` is `409` unless `baseNotes`, the notes the edit started from, still equals the stored notes: only the notes are written, so a change to the event's other fields meanwhile (the AI planner or a collaborator, TRIP-11) is no clash. |
| `PATCH /api/trips/{tripId}/items/{itemId}/booking` | `{ "bookingStatus": "needs_booking" \| "booked", "bookingDueDate": "2026-10-03" \| null, "expectedVersion": 3, "confirmationRef"?: string \| null, "plannedPrice"?: { amount, currency, label? } \| null, "recordPaid"?: boolean, "paidByUserId"?: string \| null, "restoreSnapshot"?: { confirmationRef, plannedPrice, priceSource?, paidPrice } }` (BOOK-3, BOOK-4, BOOK-8, BUDGET-11). | Editor. Changes booking state and book-by date with optional quick-confirm fields when `booked` (`confirmationRef`, `plannedPrice` as `quote`/`owner`, and `recordPaid` with optional `paidByUserId` when `paid_amount === null` and a concrete price exists, setting `paid_date = tripToday`), or `restoreSnapshot` on Undo when restoring `needs_booking`. **Booked** clears the date; 422 `flight_incomplete` for a flight without FLIGHT-2 fields. |
| `POST /api/trips/{tripId}/bookings/clear-overdue` | None (Origin + session). | Editor (`BOOK-8`). Atomically clears `booking_due_date = null` (incrementing item `version` and bumping `trips.version`) on all live `needs_booking` items on `tripId` with `booking_due_date < tripToday`, returning `{ cleared: [{ itemId, previousDueDate, version }] }`. |
| `POST /api/trips/{tripId}/items/{itemId}/restore` | Undo a deletion. | Editor. Clears `deleted_at` on the same row and bumps the trip version. 410 after 10 minutes, including when the database clock has already purged the row; 409 if the cap is full; 409 `restore_time_invalid` if the local time no longer exists or is now ambiguous in the trip zone. |
| `GET /api/health` | None. | No session, no input, no trip data: 200 `{"status":"ok"}` when the database answers `select 1` within two seconds, otherwise 503 `{"status":"unhealthy"}`. Used by the container's health check. |
| `POST /api/trips/{tripId}/invitations` | `{ "email": "..." \| "label": "...", "role": "viewer" \| "editor" \| "owner" }`, exactly one of `email` and `label` (role defaults to `viewer`). | Owner. Creates or reissues the entry with that role, rotating token and expiry, then emails the invitation when email is set up (an entry by `label` has no address and is never emailed). The response says whether it went out (`delivery`: `sent`, `failed` or `off`). Own email is 422; someone who has accepted is 409 (change their role or revoke them instead); with email set up, a new link for a pending person less than 60 seconds after the last is 429 `invitation_recent`. |
| `GET /api/trips/{tripId}/invitations` | The people the trip is shared with and their invitations, each with a role. | Owner. Never returns a token, hash or link. |
| `PATCH /api/trips/{tripId}/invitations/{invitationId}` | `{ "role": "viewer" \| "editor" \| "owner" }`. | Owner, including changing their own role. Pending, expired and accepted entries only (a revoked one is 409 `invitation_revoked`). Effective on the person's next request. |
| `DELETE /api/trips/{tripId}/invitations/{invitationId}` | Revoke. | Owner. Effective on the next request. |
| `POST /api/invitations/stage` | `{ "token": "..." }` from the URL fragment. | No session. Accepts a pending, unexpired token, or an accepted one for its bound account; sets the staging cookie; returns no trip detail. Unusable links get 404 `invitation_invalid`. |
| `POST /api/invitations/accept` | Staging cookie plus session; no token in the URL. | Signed-in user. Binds `viewer_user_id` per [Sharing and invitations](#sharing-and-invitations). Wrong account is 403 `invitation_wrong_account`; a same-user repeat is idempotent. |
| `GET /api/account/owned-trips` | The trips the user owns (see [Deletion and retention](#deletion-and-retention)), each with the other owners who would keep it and the other accepted people in the order ownership would pass to them. | Current user. |
| `DELETE /api/account` | `{ "confirm": "DELETE", "trips"?: [{ "tripId", "action": "keep" \| "delete" } \| { "tripId", "action": "transfer", "personId" }] }`, at most one decision per trip. | Current user. Settles each owned trip, deletes the account and clears the session cookie. A trip nobody else owns, with people on it and no decision, is 409 `account_decision_needed`; an unknown trip or a person no longer on it is 422. |
| `PATCH /api/account/theme` | `{ "theme": "paper" \| "instrument" \| "archipelago" }`. | Current user, same-origin. Saves the account's theme (THEME-3) and returns `{ "theme" }`; anything else is 422 `validation_error`. Idempotent. |
| `GET /api/integrations/gmail/connect` | Optional `?returnTo=` (`safePath`, defaults to `/settings`). | Signed-in user (unauthenticated redirects to `/sign-in`). Sets 10-minute HMAC-SHA256 `HttpOnly` `SameSite=Lax` cookie `gmail_oauth_state` (`Path=/api/integrations/gmail`) binding `{ nonce, userId, returnTo, exp }` and redirects `302` to Google OAuth (`gmail.readonly`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=true`). `503` if Google OAuth env vars are unset. |
| `GET /api/integrations/gmail/callback` | Google OAuth `?code=` / `?error=` and `?state=`. | Signed-in user. Verifies HMAC state cookie, `cookie.userId === actor.userId`, nonce, and expiry; always clears cookie and sets `private, no-store`. Exchanges code, reads Gmail profile email, encrypts tokens with AES-256-GCM, upserts `user_gmail_connections`, and redirects `302` to `returnTo` with `?gmail=connected` / `cancelled` / `error`. |
| `DELETE /api/integrations/gmail` | None. | Current user, same-origin (`route()`). Best-effort revokes stored token at Google's revoke endpoint, deletes `user_gmail_connections` row, returns `204`. |

**In-App AI Planner endpoints (all `Cache-Control: private, no-store`, Origin + session + role checked):**

| Endpoint | Authorization | Behavior |
|---|---|---|
| `POST /api/ai/parse-booking-pdf` | `requireTripEditor` when `tripId` is supplied, else `requireOwnerAccount` | Rate-limited (`15/min` per user, `429` with `Retry-After`), Origin-checked, `private, no-store`. Accepts `multipart/form-data` (`file <= 2 MB`, `%PDF-` magic header within 1,024 bytes), extracts text strictly in memory (`extractPdfText`, 4,500 chars / 500 ms deadline), scrubs Luhn cards/SSNs/passports via `scrubSensitiveText` (clamped to 4,000 chars) and `scrubPdfFilename`, returning `{ filename, text }` (`422` if empty/encrypted). Zero files written to disk or PostgreSQL (`BOOK-7`, `CHAT-12`). |
| `GET /api/trips/{tripId}/chat` | `requireTripEditor` | Reconcile orphaned runs and load latest 100 persisted `messages`, `pendingProposals`, `proposalSummaries` (status, summary, first 3 preview titles, total count), `activeRun` (`ActiveAiRunDTO \| null`), `aiConfigured`, and caller's `gmailStatus` (`disconnected` \| `connected` \| `expired`). |
| `POST /api/trips/{tripId}/chat` | `requireTripEditor` | Accepts `{ message, bookingAttachment?: { kind: "pdf" \| "text", label, text }, uiContext?: { activeView?, activeDay? } }`. Persists only a non-sensitive attachment marker in `trip_chat_messages` (never raw confirmation text), marks `gmail_used = true` when attached, hard-locks `apply_small_change` for the turn, injects scrubbed `<untrusted_booking_document>`, live expenses/FX/paid-due context, and `uiContext` transiently into the LLM prompt, supports `supersedeOpIds` on `propose_changes` (emitting `proposal_updated`), and streams SSE via `run-manager.ts`. Rate-limited per user. |
| `GET /api/trips/{tripId}/chat/stream` | `requireTripEditor` | Reconnect SSE to the trip's active background run (or `?runId=` within the 15s post-finish window), replaying buffered `tool_status`, accumulated text, receipts, proposals, and `gmail_expired`, then streaming live events. Enforces `gmail_used` creator isolation (`403` for non-creators) and returns `204 No Content` (`private, no-store`) when no active run exists. |
| `POST /api/trips/{tripId}/chat/runs/{runId}/cancel` | `requireTripEditor` | Explicitly cancel an active run (`AbortController.abort()`, mark `cancelled`, bump `trips.version`). For `gmail_used` runs, only the run creator or a trip owner may cancel (`403` otherwise). |
| `DELETE /api/trips/{tripId}/chat` | `requireTripEditor` | Cancel any active run on the trip, delete persisted chat messages and proposals for a fresh start. |
| `POST /api/trips/{tripId}/proposals/{proposalId}/apply` | `requireTripEditor` (`owner` if `set_trip_details` op is in the applied targets) | Atomically apply all pending ops, one `opId`, or a subset `opIds[]` (`{ opId?: string, opIds?: string[], override?: ApplyProposalOverride, overrides?: Record<string, ApplyProposalOverride> }`, where `opId` and `opIds` are mutually exclusive, `override` and `overrides` are mutually exclusive, `override` requires single `opId`, and `overrides` keys must match the selected pending ops; `CHAT-4`, `CHAT-11`). Supports pre-apply user overrides for `item` (`add_item`), `patch` (`update_item`), `tripDetails` (`set_trip_details`), `checklistItems` (`add_checklist_items`), `ideas` (`add_ideas`), and `promoteIdea` (`promote_idea`), plus verified `emailVerifiedBooking` / `recordPaid`, enforcing all `CHAT-5`, `FLIGHT-2`, and creator-isolation invariants across every op (`422` on mismatched kind, `delete_item` override, `Booked` on plain/promote overrides, `mapUrl`, or invalid fields). Returns `appliedItems?: PlanItemDTO[]` alongside `appliedItemIds` and `conflicts[]`. |
| `POST /api/trips/{tripId}/proposals/{proposalId}/dismiss` | `requireTripEditor` | Dismiss one `opId`, a subset `opIds[]`, or discard the whole proposal (`{ opId?: string, opIds?: string[] }`, `opId` and `opIds` mutually exclusive), updating proposal status and bumping `trips.version`. |
| `GET` / `PUT` / `DELETE /api/ai/draft` | `requireOwnerAccount` | Reconcile orphaned draft runs and load (`GET`), upsert manual form state + `touchedFields` + accepted items (`PUT`, merging cleanly under row lock while a draft run is active), or cancel any running draft run and clear (`DELETE`) `user_trip_drafts` (`CHAT-10`). |
| `POST /api/ai/chat/draft` | `requireOwnerAccount` | Persists the updated draft snapshot and `user` turn, inserts a `draft_ai_runs` row atomically (`409 ai_run_in_progress` if already running), launches a detached background draft run (`draft-run-manager.ts`), and streams live SSE (`run_started`, `token`, `tool_status`, `draft_proposal`, `gmail_expired`, `cancelled`, `done`, `error`). Supports `set_trip_details`, `add_item`, `update_item`, and `delete_item` in draft mode (`draftProposalOpSchema`), persists assistant messages and `applyProposalOpsToDraftState` output cleanly into `user_trip_drafts`, and keeps draft items unbooked estimates. |
| `GET /api/ai/chat/draft/stream` | `requireOwnerAccount` | Reconnect SSE to the caller's active `draft_ai_runs` execution (or `?runId=` within the 15 s post-finish window) with buffered replay, returning `204` (`private, no-store`) when idle. |
| `POST /api/ai/chat/draft/runs/{runId}/cancel` | `requireOwnerAccount` | Explicitly abort and mark a running `draft_ai_runs` execution `cancelled` (`AbortController.abort()`). |
| `POST /api/trips` (extended) | `requireOwnerAccount` | Accepts optional validated `initialItems[]` (`source = 'ai'`), `initialMessages[]` (`trip_chat_messages`), and `clearSavedDraft: true` (deleting `user_trip_drafts` inside the same transaction), then triggers `autoPin`. |

Every write that takes `expectedVersion` returns 409 when it is stale.

Auth.js owns `/api/auth/*` and the OAuth callback; these need HTTPS and correct Google redirect URIs (and, for Apple, a site whose host and `/api/auth/callback/apple` are on the Services ID).

### Response DTOs

Responses are explicit camel-case DTOs from `src/shared/dto.ts` and `src/shared/places.ts`, never database rows. They never expose owner IDs, Auth.js records, token hashes, or internal fields.

```ts
type Role = "owner" | "editor" | "viewer";
type TripStatus = "upcoming" | "ongoing" | "past";
type DueState = "upcoming" | "due_today" | "overdue";
type MoneyDTO = { amount: string; currency: string };
type TimeChoiceDTO = "earlier" | "later";
type LatLon = { latitude: number; longitude: number };

type TripSummaryDTO = {
  id: string;
  title: string;
  destination: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // inclusive
  timeZone: string;
  status: TripStatus;
  daysToStart: number | null;  // upcoming only, trip time zone
  dayIndex: number | null;     // ongoing only, 1-based
  daysSinceEnd: number | null; // past only, trip time zone
  dayCount: number;            // inclusive length
  role: Role;
  primaryOwner: boolean;       // you created the trip (a co-owner is an owner who did not)
  ownerName: string | null;    // the creator, for everyone else ("shared by")
  creatorGone: boolean;        // the creator deleted their account
  atlasLocation: (LatLon & { source: "catalog" | "owner" }) | null;
  cover: { version: string; full: string; small: string; width: number; height: number } | null; // DASH-8: version, the two images' addresses, the full one's size
  aiRunning?: boolean;         // CHAT-9: true only when caller can edit and a live AI planner run is active
};

type BookingTaskDTO = {
  tripId: string; tripTitle: string; itemId: string; itemTitle: string;
  dueDate: string | null; state: DueState | "no_due_date";
};

type DashboardStatusEventDTO = {
  id: string; title: string; time: string | null; sortInstant: string | null;
};

type DashboardStatusDTO =
  | {
      kind: "ongoing"; tripId: string; title: string;
      dayIndex: number; dayCount: number; today: string;
      todayEvents: DashboardStatusEventDTO[];
    }
  | {
      kind: "upcoming"; tripId: string; title: string;
      daysToStart: number; flightRoute: string | null;
    };

type DashboardDTO = {
  canCreateTrips: boolean;     // from the server-side owner allowlist
  recentCurrencies: string[];  // newest first; empty unless you are on the allowlist
  trips: TripSummaryDTO[];
  ownerBookingTasks: BookingTaskDTO[];
  statusTrip: DashboardStatusDTO | null; // featured ongoing or next upcoming trip (DASH-7, TRIP-5)
  activeNewTripDraft: {                   // CHAT-10: allowlisted owner's persisted /trips/new draft summary; null when none
    title: string;
    destination: string;
    startDate: string;
    endDate: string;
    itemCount: number;
    updatedAt: string;
    aiRunning: boolean;
  } | null;
  revision: string;            // changes whenever any visible trip, member, or owner draft changes (TRIP-11)
};

type TripDayNoteDTO = { title: string | null; note: string | null };

type TripDetailDTO = {
  trip: TripSummaryDTO & { version: number; budget: MoneyDTO | null; today: string };
  items: PlanItemDTO[]; // timeline order; the booking list is derived from these
  dayNotes: Record<string, TripDayNoteDTO>; // keyed by YYYY-MM-DD (PLAN-7)
  checklist: ChecklistItemDTO[];
  ideas: TripIdeaDTO[];
  plannedTotals: Array<{
    currency: string; total: string; unverifiedCount: number; priceCount: number;
    byType: Array<{ type: PlanItemDTO["type"]; amount: string }>;
  }>;
  paidTotals: Array<{ currency: string; total: string; paidCount: number }>;
  budgetComparison: { currency: string; budget: string; planned: string; remaining: string; over: boolean } | null;
  exchangeRates: Array<{
    fromCurrency: string; toCurrency: string; rate: string;
    source: "manual" | "reference"; fetchedAt: string | null; updatedAt: string;
  }>;
  convertedBudgetComparison?: {
    currency: string; budget: string; convertedPlanned: string; convertedPaid: string;
    remaining: string; over: boolean; unverifiedCount: number;
    convertedCurrencies: string[]; missingCurrencies: string[];
  } | null;
  recentCurrencies: string[]; // empty unless you are an owner of this trip
  pendingProposals: TripProposalDTO[]; // empty for viewers; email-backed ops scoped to creator
  activeAiRun: ActiveAiRunDTO | null; // CHAT-9: active background run metadata; always null for viewers
  members: Array<{ id: string; name: string; role: Role }>; // active owner + accepted collaborators only
  expenses: TripExpenseDTO[]; // live standalone trip expenses (newest first)
  currentUserId: string; // signed-in user ID for UI attribution defaults
};

type FlightEndpointDTO = {
  airportCode: string | null;
  localDateTime: string | null; // YYYY-MM-DDTHH:mm, no offset
  timeZone: string | null;
  timeDisambiguation: TimeChoiceDTO | null;
  coordinates?: LatLon | null;
};

type FlightDetailsDTO = {
  plannedDepartureDate: string | null;
  airline: string | null;
  flightNumber: string | null;
  departure: FlightEndpointDTO;
  arrival: FlightEndpointDTO;
};

type PlanItemDTO = {
  id: string; version: number;
  type: "flight" | "lodging" | "transport" | "meal" | "activity" | "other";
  title: string; source: "ai" | "manual";
  reviewedAt: string | null; // a person marked this AI draft reviewed (CHAT-5)
  location: string | null; notes: string | null;
  links: Array<{ label: string; url: string }>;
  mapUrl: string | null;
  mapProvider: "Google Maps" | "Apple Maps" | "OpenStreetMap" | "Amap" | "Baidu Maps" | string | null; // exact-host match, else the host
  coordinates: (LatLon & { source: "map_link" | "lookup" | "airport" }) | null; // lookup: an automatic pin (MAP-2)
  bookingStatus: "not_required" | "needs_booking" | "booked";
  bookingDueDate: string | null;
  bookingDueState: DueState | null;
  plannedPrice: (MoneyDTO & { label: "estimate" | "quote"; source: "ai" | "owner" }) | null;
  localDate: string | null; localTime: string | null; timeZone: string | null;
  durationMinutes: number | null;
  timeDisambiguation: TimeChoiceDTO | null;
  timelineDate: string | null; sortInstant: string | null;
  flightDetails: FlightDetailsDTO | null;
  createdAt: string; updatedAt: string;
};

type PlaceDTO = { id: string; label: string; latitude: number; longitude: number; kind: "city" | "country"; timeZones: string[] }; // zones best first

type FieldError = { path: string; code: string; message: string };

type InvitationDTO = {
  id: string;
  email: string | null;       // the address of an email invitation; null for one by link
  label: string | null;       // what the owner called someone invited by link; null for an email invitation
  joinedAs: string | null;    // for an accepted link entry: the name the person signed in with
  role: Role;                 // what the person may do once they accept (or does now)
  status: "pending" | "accepted" | "expired" | "revoked";
  expiresAt: string | null; acceptedAt: string | null; revokedAt: string | null;
};

type InvitationDelivery = "sent" | "failed" | "off"; // emailed, email failed (copy the link), or email isn't set up

type InvitationLinkDTO = { invitationId: string; invitationUrl: string; expiresAt: string; invitation: InvitationDTO; delivery: InvitationDelivery };

// A trip the person owns, for choosing what happens to it when they delete their account.
type OwnedTripDTO = {
  id: string; title: string; startDate: string; endDate: string;
  otherOwners: string[];       // who keeps owning it if they leave (names or addresses); empty when nobody else does
  people: Array<{ id: string; name: string; role: Role }>;  // everyone else on it, by address or link label, in the order ownership would pass
};
```

Return types: `GET /api/trips` returns `DashboardDTO`; trip detail returns `TripDetailDTO`; trip creation returns `TripSummaryDTO`; item create, update, duplicate, notes, booking and restore return `PlanItemDTO`; place search returns `PlaceDTO[]`; invitation acceptance returns `{ tripId }`; invitation creation or reissue returns `InvitationLinkDTO` once, and the URL is never stored or listed; delete and revoke return `204`. The server computes due states, totals and trip status so the browser's zone or floating-point behavior cannot change them.

### API validation and error semantics

| Status | Use |
|---|---|
| `200` | Read or update success, or an idempotent retry. |
| `201` | Created trip, item or invitation. |
| `204` | Delete or revoke with no body. |
| `400` | Malformed request envelope. |
| `401` | Missing or expired session. |
| `403` | Signed in but forbidden (a viewer writing or calling AI chat endpoints, an editor calling an owner-only route, a non-owner on an account-level route, a missing or mismatched `Origin`, `invitation_wrong_account`). |
| `404` | Missing item, proposal, or trip, no read access to the trip, or `invitation_invalid`. |
| `409` | Version conflict (`expectedVersion` / `field_conflict`), incompatible invitation state, the 250-item cap (`item_cap`) on create, duplicate, restore or proposal apply, `time_zone_confirmation_required`, `restore_time_invalid`, `last_owner` (demoting or revoking a trip's last owner) or `account_decision_needed`. |
| `410` | Restore after the 10-minute window. |
| `413` | Body over 1 MiB. |
| `422` | Well-formed request with invalid fields, with error paths. Also inviting the owner's own email. |
| `429` | `invitation_recent` (email resend within 60 s), or per-user AI chat rate limit exceeded. |
| `500` | Sanitized unexpected error with a request ID; retry guidance where the operation is safe. |
| `503` | Optional integration (`AI_BASE_URL` or `GEOAPIFY_API_KEY`) not configured on the server. |

Queries are parameterized. Trip and item writes are conditional on `version = expectedVersion` and bump `version` and `updated_at` in the same statement. Item transactions lock the parent trip row first, so the time-zone preview and the item cap cannot race a child edit. On `409` the UI keeps the user's input, explains the record changed elsewhere and offers reload and reapply. There is no merge UI.

## 5. Domain rules

### Time zones

- Trip `start_date` and `end_date` are inclusive calendar dates, not instants. Trip status and day counts use today's date in the trip zone.
- A non-flight item stores a date and an optional local time. A null item zone inherits the trip's current zone; an explicit item zone wins.
- Placement: a date-only item appears under **Unscheduled** for its date; an item with no date appears under **Undated**; a time without a date is invalid. A flight placeholder uses `planned_departure_date` in the trip zone and appears under **Undated flights** when that is absent. An exact flight segment appears on its departure local date and sorts by its departure instant; each endpoint uses its airport's zone.
- Local times are never parsed as UTC. One tested module (`src/shared/time.ts`) converts local date/time and zone to instants; the browser uses it for client-side grouping and checks, and the server's result is authoritative.
- A local time in a DST gap is invalid. A repeated local time needs an owner choice of the earlier or later offset, stored in `time_disambiguation`. Nothing shifts silently.
- Zone names are stored in canonical spelling (`asia/tokyo` becomes `Asia/Tokyo`).
- Order is derived from the schedule; there is no drag ordering. Equal instants and date-only or undated items fall back to creation order.
- Editing the trip date range keeps item dates; items outside the range stay visible with a warning. The Dates section's warning counts only events inside the current range that the new range would leave out (`newlyOutside` in `src/features/trips/TripDetails/date-range.ts`); events already outside are not counted again.

**Changing the trip time zone.** The preview (`POST …/time-zone-preview`) lists every event whose local time will be read in the new zone and every booking task with a book-by date, stating whether its due state changes. It flags repeated times that need an earlier/later choice and nonexistent times the owner must fix (edit the time or give the item its own zone) before saving. On confirmation, dates and wall-clock times stay as saved; only non-flight items that inherit the trip zone are reinterpreted, and ordering is recomputed. Explicit item zones, airport zones and book-by dates never change.

### Money

- Amounts are nonnegative decimal strings with at most 14 integer and 4 fractional digits, stored as `NUMERIC(18,4)`. JSON numbers are rejected. Currency codes are uppercase and checked against a maintained ISO 4217 list. Manual and AI-drafted amounts share these bounds. Nothing is rounded or converted.
- Every AI-supplied price is an `estimate` with `price_source = 'ai'`. The UI's "unverified estimate" means `price_source = 'ai'` (BUDGET-4). An owner save that changes the amount, currency or label makes the price owner-entered. Saving an unchanged AI price keeps AI provenance unless the owner ticks the confirmation control, which sends `confirmPrice: true`. The comparison uses normalized decimal strings, never floating point.
- `server/modules/trips/budget.repository.ts` sums with exact decimal arithmetic and returns `plannedTotals` (per currency and item type, with `unverifiedCount` and `priceCount`) and `budgetComparison` (only for the budget's currency), all as decimal strings. There is no mixed-currency sum. The browser formats with `Intl.NumberFormat` and never adds money.
- Display: whole amounts show no decimals; amounts with a fraction show at least the currency's usual minor digits (`$12.50`).
- **Display-only FX conversion (`BUDGET-10`, `src/shared/money.ts`, `src/server/modules/trips/fx.service.ts`):** When a trip has a budget and foreign-currency items or saved foreign rates targeting `budget.currency`, `convertedBudgetComparisonOf` computes a display-only total in `budget.currency` using exact `BigInt` scaled multiplication rounded half-up (`convertExactDecimal`) to `currencyMinorDigits(budget.currency)` (`0` for `JPY`/`KRW`, `2` for `USD`/`EUR`, `3` for `KWD`/`BHD`), explicitly reporting both `convertedCurrencies` and unrated `missingCurrencies`. Changing or clearing a trip's budget currency (`updateTrip` / `updateTripFields` / AI `set_trip_details`) prunes stale `trip_exchange_rates`. `fetchReferenceRates` sends only validated 3-letter uppercase ISO 4217 currency codes upstream (`api.frankfurter.dev/v1/latest` primary + `open.er-api.com/v6/latest` fallback for non-ECB currencies, overridable or `"off"` via `FX_RATES_URL`) with a 5 s timeout, 256 KB response cap, 1 h 500-entry LRU cache, and 1 req/s public upstream pacing, inverting quotes to 10 decimals in `BigInt`. Stored `plan_items` prices never mutate.

### Booking status and due state

On each read, the server computes today in the trip zone:

```text
if booking_status != needs_booking: omit
else if booking_due_date is null: no due date (trip booking view and dashboard count)
else if today < booking_due_date: upcoming
else if today == booking_due_date: due today
else: overdue
```

```text
not_required ──owner action (non-flight)──> needs_booking
needs_booking ──owner books──> booked
booked ──owner reopens task──> needs_booking
needs_booking ──owner clears need──> not_required
```

Only owners and editors change status. Flights are never `not_required`; a new or AI-drafted flight starts as `needs_booking`. Moving to `booked` validates flight completeness and clears the due date; reopening needs a new due date if wanted. Non-email AI actions (`CHAT-5`) can set only `not_required` or `needs_booking`, and flights only `needs_booking`; email-verified proposals (`GMAIL-4`/`GMAIL-6`) may propose `booked` for explicit user confirmation. A trip-zone change can change the due state but never the stored date. For users who opt in on `/settings` (`BOOK-5`–`BOOK-6`), a daily external cron triggers `POST /api/internal/reminders/run` (guarded by `Authorization: Bearer <REMINDER_CRON_SECRET>`) or runs `npm run reminders:send`; the sweep acquires a PostgreSQL session advisory lock (`pg_try_advisory_lock`) to prevent overlapping double-sends, sends at most one privacy-safe digest email per user over configured SMTP (`SMTP_URL` + `MAIL_FROM`), and records sent `(user_id, item_id, due_date, kind)` tuples in `booking_reminder_log` after SMTP success. There is no push-token table or in-process scheduler daemon.

**Booking view.** Each trip has a dedicated `?view=bookings` view, linked from its dashboard card when a trip you can edit has pending tasks. `BookingList` derives the tasks from the trip items and groups them into due now (overdue or due today), coming up and no date. `BookingTask` opens the event (TRIP-10). For owners and editors, **Mark booked** and the inline book-by date call `PATCH …/booking`. **Mark booked** is offered only when `flightReadyToBook` (`src/shared/booking.ts`) passes; the server checks again. Its toast's **Undo** sends `needs_booking` with the previous date and the new version. A row shows the saved result at once and then refreshes the page data; a 409 keeps the row's message and reloads the data so a retry uses the newer version. Viewers get the same grouping without write controls.

### Dashboard

- One query returns owned trips (while allowlisted) and accepted shared trips, deduplicated, each with a `role`. It feeds both the list and the globe; nothing else reaches the globe. `canCreateTrips` drives the empty state and create actions; an account with no trips sees an empty state with account settings and deletion.
- `ownerBookingTasks` covers the trips you can edit (your own, and ones where you are an editor or owner) and includes tasks with no book-by date (`no_due_date`). The dashboard uses it only for a per-trip count and overdue count; each such card with tasks links to `/trips/{tripId}?view=bookings`. There is no dashboard task list or global booking action. When the signed-in user has recorded paid items on trips they own, `recordedSpending` feeds the compact **Recorded spending** (`BUDGET-9`) card grouped by payment year and currency.
- **Layout (DASH-7).** The globe is the main view, with one column of 400 px beside it: `SmallSkyCard` for the trip under way or the next to leave, then `TripList`. Nothing about the layout is kept in browser storage and there is no divider to drag. `Hero` is the introduction for an account with no trips.
- The status filter lives in `?filter=` and applies to list and globe. Returning from a trip (Back or All trips) restores the filter, list scroll and focus on that trip's card or booking shortcut.
- **Card menu.** A card for a trip you own has a three-dot menu (the shared `Menu`, with `MenuLink` items) whose **Trip details** and **Share** link to `/trips/{tripId}?trip=details` and `?share=1`, so the trip page opens with that panel. Other roles get no menu.
- **New trip** opens the page `/trips/new` (`NewTripWorkspace`): the form on one side and the AI Planner on the other. `NewTripFields` asks where and when first and names the trip from them; the time zone comes from the place and sits in one line with **Change**, and the budget is behind **More options**. An account that can't create trips is sent back to the dashboard.
- The list renders at once; the globe loads lazily. If it fails, a short error replaces it and the list, filters and point editor keep working. A trip without a point stays in the list, and the owner can set one.
- **Desktop layout.** At 1,061 px wide and 620 px tall or more, the dashboard fits one screen and the page never scrolls: the globe fills the left stage, with its controls and legend at the foot, and the column (`data-dash-scroll`) scrolls inside itself. Wheel over the list scrolls it; wheel over the globe zooms. In a short window the page scrolls and the globe stays in view. At 1,060 px and narrower everything is one column: the sky card, the list, then the globe.
- **Globe.** A canvas orthographic globe from `d3-geo` and `world-atlas` land-110m, with no WebGL. It keeps the [Atlas v1](atlas-v1.md) behaviors: intro spin, a pulse that stops after 10 s idle, drag, wheel and button zoom, reduced motion and the shared-point callout. Borders are a `topojson` mesh of `world-atlas` countries-110m, stroked thinly. Country names sit at the centroid of each country's largest polygon, largest countries first, and show only when the country is wide enough on screen, away from the horizon and clear of other names, markers and marker labels.
- **Globe motion** (`globe-motion.ts`). Wheel, keys and buttons set a zoom target the camera approaches exponentially (settling in about 0.6 s). A drag released while moving coasts and decays (about half a second); a drag that pauses first does not coast. Reduced motion zooms directly and never coasts.
- **Phone header.** At 600 px and below, the header hides its **Atlas** link because the logo goes to the dashboard. Booking work is reached from each trip rather than the global header.

### Trip cover

A trip's cover (DASH-8) is one owner-chosen image at two sizes, kept in the database.

- **Choosing it (browser).** The trip details' **Cover** section (`CoverSection`, owners) takes one file from a file input (`accept="image/*"`). `cover-image.ts` decodes it through an `<img>`, so the browser applies the photo's orientation and Safari can read HEIC. It refuses an image under 200 px on its short side or more than three times as long as it is wide, then draws two copies over white on a canvas: **full**, at most 1,600 px on its long edge, and **small**, at most 480 px, never enlarged. Both are encoded as JPEG: small at quality 0.8, full at 0.86, stepping down to 0.78, then 0.7, then a 1,280 px long edge until the two fit in 1,000,000 bytes, under the 1 MiB body limit with room for the form. Re-encoding leaves the original's metadata behind (EXIF location, camera and time, XMP, embedded thumbnails).
- **Upload.** `PUT /api/trips/{tripId}/cover` sends the two as the `multipart/form-data` parts `full` and `small`, with `base`, the cover `version` the change started from (empty when there was none). As with a [field-level save](#field-level-saves), a cover changed elsewhere meanwhile is a 409 `field_conflict` on `cover`, so nobody's change is overwritten unseen. `api()` takes a `FormData` body, so the upload counts as this tab's own write (TRIP-11).
- **Checking and storing (server).** `covers/jpeg.ts` walks each part's JPEG segments. It accepts only an 8-bit baseline, extended or progressive JPEG (SOF0 to SOF2) with one frame, at least one scan and an end marker. It keeps what decoding needs (quantization and Huffman tables, restart interval, frame, scans), the JFIF header without its thumbnail, and Adobe's colour-transform marker. It drops every other application segment (EXIF, XMP, ICC profiles, IPTC and the like), comments, a JFIF extension thumbnail and anything after the end marker, so even a client that skipped re-encoding cannot store metadata. Sizes come from the frame header: full at most 2,048 px and small at most 640 px on the long edge, every side at least 32 px, small no larger than full, the two the same shape within 2%, and neither more than 3:1. A refused part is 422 with its path (`invalid_image`, `image_size` or `image_shape`); a body that isn't a form with both parts is 400. Under the trip lock (`requireTripOwner`), the service then checks `base`, upserts the `trip_covers` row and sets `trips.cover_hash` (the SHA-256 of the stored full image), `cover_width` and `cover_height`, bumping the version once, and returns the trip summary. The cover's `version` is the hash's first 16 hex characters.
- **Removing it.** `DELETE /api/trips/{tripId}/cover` with `{ "base": "<version>" }` deletes the row and clears the three columns, bumping the version. Undo, for a replacement or a removal, happens in the browser: before saving, the section fetches the current two images, and Undo uploads them again (or removes the cover a trip didn't have before), with the new cover as its `base`, so an Undo after someone else's change is refused. If that fetch fails, the save goes ahead without Undo.
- **Serving it.** `TripSummaryDTO.cover` holds its `version`, the two addresses, `/api/trips/{tripId}/cover?size=full|small&v=<version>` (so an address changes only with the image), and the full image's size, which the page uses to reserve the image's space. `GET` returns the stored bytes as `image/jpeg`, `private, no-store`, with the proxy's `nosniff`, to anyone who can read the trip; others get 404, as does a trip with no cover. Cards and the header load the small copy; only the full-size view loads the full one.
- **Showing it.** A dashboard card shows the cover beside the title, or a small sky with the trip's first letter when there is none. On the trip page, **View cover** in **More** opens the full image in a dialog (see [Trip page v1](trip-page-v1.md)). A cover changed elsewhere arrives with the next refresh, with the note "Trip updated."

### Trip and event forms

- **Saving.** An existing event or trip is edited where it is shown and saved field by field (see [Field-level saves](#field-level-saves)); a new event or trip is one form submitted once. Each shows Saving…, Saved or the error where it was edited and keeps what was typed on failure.
- **Main destination** suggests places from the bundled catalog as you type (WAI-ARIA combobox); free text is still allowed for multi-stop trips. Picking a suggestion stores its exact label, so the trip gets a globe point.
- **End date** follows the start date (set to it when empty or earlier) and cannot be earlier.
- **Trip time zone** shows about 60 zones with one or two well-known places each, ordered by current GMT offset ("GMT-7 · Los Angeles, Vancouver"; a second zone at the same offset only where clock rules differ, such as Phoenix). The destination's suggested zones and this device's zone sit above the list, and **Not listed? Show all** switches to every IANA zone by region. On a new trip the destination's main zone applies until the owner picks one.
- **Place zones.** `places.json` stores each place's IANA zones (`tz`) and a prominence rank from Natural Earth's full populated-places file. The data build corrects bad source zones: a zone more than 3.5 hours from solar time is dropped, a zone that disagrees with 3 or more agreeing neighbors within 150 km is replaced, and a place without a zone borrows the nearest one in the same country. A country lists the zones of its places, capital first.
- **Currency pickers** (budget and event price) list the owner's recently used currencies first (budgets by trip creation, prices by last edit, deleted events excluded), then popular travel currencies, then all codes A to Z, each with its name. A new budget defaults to the most recent currency; a new price defaults to the last currency used on that trip, then the trip budget's. **Budget** is one control: amount and currency side by side at the same height.
- **Event and airport zones.** The event's own zone and both airport zones use `TimeZoneSelect` with a label, hint and empty first choice (`Trip zone (GMT-10 · Honolulu)` or `Choose the airport's zone`). The full zone list loads after hydration, so the server-rendered phone event page cannot mismatch.
- **Outside-trip note.** The When and Flight fields show a note while the chosen date (a flight's departure or planned date) is outside the trip range. Date inputs have no min or max, because events outside the trip (parking the night before) are allowed.
- **Flights.** **Booked** stays disabled until both airport codes, local date-times and zones are filled (FLIGHT-2); the server enforces the same rule.

### Field-level saves

The event view and the trip details save what the person changed where they changed it (TRIP-10, DASH-6).

- **Contract.** A save sends `changes` (only the fields that changed) and `base` (the values those fields had when the edit began), both keyed by `ITEM_FIELDS` or `TRIP_FIELDS` (`src/shared/fields.ts`). Under the trip lock the server turns the stored row into the same shape (`itemInputOf` from the item DTO, `tripFieldsOf` from the trip row), compares each changed field with its base by value (`sameValue`, key order ignored) and refuses the whole save with 409 `field_conflict` naming the fields that differ. Otherwise it merges the changes (`mergeFields`; `mergeItemFields` also swaps a flight's schedule fields for an event's, or back, when the type crosses), validates the merged result with the full schema and writes it through the same path as a full edit (`writeItem`, `writeTrip`). Fields the save does not name are never written, so a change elsewhere to another field (the AI Planner, another tab, someone the trip is shared with, or an event edit that moved the trip version) is kept.
- **Client.** `useInlineField` (`src/lib/use-inline-field.ts`) holds one value's or section's draft, the value it started from, and its status (saving, saved with an optional note and Undo, or the error and field messages). `InlineEdit` (`components/ui/InlineEdit`) shows a value as a button and opens its controls in place: Enter, picking a value or focus leaving the controls saves, Escape goes back, and focus returns to the value when the controls close from the keyboard. `EditSection` (`components/ui/EditSection`) turns a section's view into its fields with Save and Cancel. `SaveStatus` shows the status line. `saveEventFields` (`EventPanel/event-edit.ts`) and `saveTripFields` (`trips/trip-edit.ts`) send only the fields that differ from where the edit began. Undo sends the old values back with the saved ones as `base`.
- **Leaving a panel.** Every value and section inside a panel registers with it through the `PanelEdits` context (`usePanelEdits`): its saves in flight, and whether it holds an unsaved change, read from refs so the answer is current between renders. Whatever leaves the panel (close, Escape, the faded page, Previous/Next, the bar's Duplicate and Delete, browser Back) first waits for the saves in flight, so a save about to land is never offered for discarding; then asks **Keep editing** or **Discard changes** if anything is still unsaved; then saves the notes, where a failure asks **Stay** or **Leave without saving**. Browser Back closes at once only when nothing is saving or unsaved, notes included (`NotesEditorHandle.pending`); otherwise the panel keeps its history entry and goes the same way. Duplicate and Delete then send the newest version saved from the panel. A key a control handled itself (Enter on a destination suggestion, Escape closing its list) does not also save or cancel the value around it. A failed Undo says why and offers **Try again**, except after a conflict, which a retry can't fix.

### On-the-road essentials (day notes, insights, calendar export)

- **Day titles and notes (`PLAN-7`).** `PUT /api/trips/{tripId}/days/{date}` is a full replacement of `{ title, note }`: omitted or blank fields become `null`. It validates `dayNoteInputSchema` (trimmed `title <= 120`, `note <= 2,000`, NUL bytes rejected, strict) and requires `date` to be a valid date inside `[startDate, endDate]` or matching a live item's `timelineDate` (`422` otherwise) under the trip lock (`requireTripEditor`). Clearing both fields deletes the `trip_day_notes` row; every write bumps `trips.version` so `TRIP-11` revision polling refreshes other tabs. `getTripDetail` returns `dayNotes`, and `buildTripContext` (`src/server/modules/ai/context.ts`) filters day notes to current trip/item dates and caps the snapshot at 60 notes.
- **Nightly lodging spans and sanity checks (`PLAN-6`, `PLAN-8`).** Pure shared functions in `src/shared/trip-insights.ts` run identically on server and browser:
  - `computeLodgingByNight(items)` spans each dated `lodging` item across `min(60, max(1, round(durationMinutes / 1440)))` nights (default 1), and `continuingLodgingForDate(byNight, date)` filters to `nightIndex > 1` so Days 2..N show a quiet stay indicator without duplicating Day 1's check-in row.
  - `computeTripSanityChecks(trip, items, options?)` emits typed non-blocking warnings: `overlap` (same-day timed non-lodging intervals overlapping or exact identical start instants; flights with both endpoints use `[depMs, arrMs]` and departure-only flights still flag exact start-time clashes), `missing_lodging` (uncovered nights `startDate .. endDate - 1` on multi-day trips), and `tight_transfer` (consecutive timed non-flight items on the same day with coordinates, `durationMinutes > 0` on the first, and no timed flight departing between them—when `options.routedDriveMinutes` provides a leg duration `driveMin`, flagging `driveMin > gapMinutes` or `gapMinutes < 45 && driveMin >= gapMinutes - 5`, and otherwise falling back to `0 <= gap < 45 min` and `haversineKm >= 25`). Dismissals are a per-device view preference, not shared state: `SanityChecks` keeps dismissed warning ids per trip in `localStorage` (`fieldnotes:dismissed-checks:<tripId>`, at most 200 ids, no trip content), and a warning id changes with its date and items.
- **RFC 5545 `.ics` export (`TRIP-12`).** `buildTripIcs` in `src/shared/ics.ts` generates CRLF-delimited, 75-octet UTF-8-folded `VCALENDAR` output (`PRODID:-//Field Notes//Travel Planner//EN`, deterministic `UID:<item.id>@fieldnotes`). Timed items export UTC `DTSTART`/`DTEND` (flights with complete endpoints use exact departure→arrival UTC; other timed items without duration default to 60 min); unscheduled dated items export all-day `VALUE=DATE` spans (multi-night untimed lodging spans its nights); `?day=YYYY-MM-DD` filters to that day plus continuing lodging stays. `GET /api/trips/{tripId}/calendar.ics` uses `requireTripRead` (allowing owners, editors, and viewers) and returns `Content-Type: text/calendar; charset=utf-8`, a sanitized `Content-Disposition: attachment` filename, and `Cache-Control: private, no-store`.
- **The live day (`PLAN-11`, `TRIP-14`, `TRIP-16`, `TRIP-17`, `CHAT-13`).** Pure functions of the events and a time that is passed in, used by the page, the dashboard and the AI context alike, so they can't disagree: `buildLiveDay` (what is on, next, later and open), `planDelay` (what running late does to the day), `ideasThatFit` and `leaveBy` in `src/shared/live-day.ts`; `sunTimes` and `skyPhase` in `sun.ts`, with the day's place chosen in `day-sun.ts`; `parseQuickCommand` in `quick-commands.ts`. The components are in `src/features/trips/live-day/`. `plan_items.outcome` (`done` or `skipped`) is read through `src/shared/outcome.ts`.
- **Rapid planning and free-window bridges (`PLAN-9`, `PLAN-10`, `IDEA-3`).** `src/shared/quick-add.ts` provides pure, zero-React helpers: `parseQuickAdd` (optional leading 12h/24h time, embedded recognized `https://` map URL extraction via `parseMapUrl`, `· type`/`#type` hints), `shiftLocalTime` (same-day `HH:MM` nudges returning `null` if crossing midnight), `parsePastedIdeaLink` (validates `http(s)://` via `parseWebUrl`, cleans recognized map URLs, extracts human place titles from Google/Apple Maps paths/queries while ignoring raw coordinate queries). `computeDayFreeWindows` in `src/shared/trip-insights.ts` detects `>= 180 min` gaps overlapping `08:00–21:00` local between consecutive timed items on the same day, treating lodging check-ins as 60 min and capping non-lodging spans at 360 min. `promoteIdea` (`ideas.service.ts`) and `promote_idea` (`proposal.service.ts`) inspect `idea.links` via `firstMapUrl`, populating `map_url`, coordinates, and `pin_source = null` directly and skipping redundant `autoPin` when already linked.

### Trip page and day map

Product rules are TRIP-1 to TRIP-11, MAP-1 to MAP-9 and BUDGET-6 to BUDGET-7; layout and visuals are in [Trip page v1](trip-page-v1.md).

- **Route and state.** `/trips/[tripId]` is a full page with a persistent **Itinerary / Bookings / Ideas / Prep** switch (`?view=bookings|ideas|prep`). `getTripDetail` fetches items, day notes, checklist, ideas, `recentCurrencies` (owners), and creator-isolated `pendingProposals` (owners/editors) in one parallel `Promise.all`, while computing `plannedTotals`, `paidTotals`, and `budgetComparison` purely in memory via exact BigInt decimal helpers (`src/shared/money.ts`). `TripPage` initializes `pendingProposals` from SSR for zero-jump first paint and defers `GET /api/trips/{tripId}/chat` until the AI Planner dock is opened. Switching views, days, and the AI dock updates the URL via `window.history.replaceState` without network requests or added history (keeping a `popstate` listener aligned with `useTripPanels`), so the selected `?day=YYYY-MM-DD` stays available offline and when returning from a phone event; an unknown day falls back to `all`. Side panels have addresses (`panel-request.ts`, `useTripPanels.ts`): `?event={itemId}`, `?add={date|all}`, `?trip=details|budget|globe` and `?share=1`. Opening one pushes a history entry with `window.history.pushState` (which the Next.js router follows), so browser Back closes it; moving within a panel (Previous and Next, a new or duplicated event) replaces it; closing goes Back when this page pushed the entry and otherwise replaces it. A `popstate` listener, added once because the router re-renders the page during the event, closes a panel whose entry is left (or pushes it back while unsaved changes are asked about) and opens one arriving by Forward. The address opens its panel on load, so links and reloads work. Arriving afresh (a link), the page replaces its entry with the address without the panel and pushes the panel's over it, so Back closes the panel (asking about unsaved changes) rather than leaving the page with them. A panel's entry carries a mark in its history state (`src/lib/panel-history.ts`), so coming back to it (Back or Forward from another page, a reload) reuses it instead of pushing again, which would drop the entries ahead of it. A `router.refresh()` replaces the entry's state without custom keys, so while the panel holds the entry the page puts the mark back after each render. A person whose role can't use that panel gets none, and the address drops it. The page reads the address in the browser (`panelFromSearch`), not from the server render: Back to a page restores the render it first had, whose panel may have closed since. History changes happen before any `router.refresh()` they accompany, since a refresh in flight while the address changes can reload the page. `TripPage` also maintains optimistic local `liveItems` state (for delete, restore, review, and `EventPanel` saves/creates/notes) that updates the timeline, costs, and highlights immediately while `router.refresh()` reconciles in the background without clobbering in-flight writes. Tabs cover every date from `startDate` to `endDate` plus any out-of-range item dates. Day numbers are `date − startDate + 1`. At widths above 600 px, day tabs follow the WAI-ARIA tabs pattern (tablist, `aria-controls`, roving `tabindex`, arrow keys). Phones use a labelled native select with Previous/Next buttons over the same ordered dates and `selectDay` action (see [Trip page v1](trip-page-v1.md#pages-and-states)). On phones, an event opened from Bookings uses its own page with `?view=bookings`. Previous/Next replaces that event address. An in-memory origin marker lets **Back to trip** pop the event entry, so the next browser Back reaches the dashboard; a direct or reloaded event URL falls back to the trip address. The marker is cleared when the trip page mounts. Escape closes the open menu, panel or dialog; on the page itself it does nothing.
- **Layout.** The trip page has no fixed maximum content width. One title row holds back, the title, one facts line and the actions, and it is the same in all four views. Under it are the tabs, which stick to the top, and in Itinerary the day strip (`DayStrip`), a row of ARIA tabs whose bars show how full each day is (`day-shape.ts`). From 1,061 px the plan has a second column of 440 px, `SidePlace`, which holds one thing at a time: the map, an open event or the AI Planner. It sticks under the tabs and always reaches the foot of the window. At 1,060 px and below there is one column. On phones the app header is hidden on a trip, because back leads home, and `AskBar` stays at the foot of the screen. Costs belong to the plan column, after its events. These are presentation decisions and do not change the trip DTO or routes.
- **Sections.** Pin numbers are assigned once across the trip and reused in the stop list. Within a day, timed events come first and date-only events follow under **Unscheduled**. **Undated flights** and **Undated** follow the last day, in Whole trip only (TRIP-2). Events deleted during the visit are listed under **Recently deleted** with a Restore button, so undo stays reachable after the toast closes.
- **Sky card.** `SkyCard` shows what the day is doing now and `SmallSkyCard` shows it on the dashboard. Both, with the timeline, the day strip, typed sentences and the AI context, read `buildLiveDay` (`src/shared/live-day.ts`), so they cannot disagree about what is on, next or open; see **The live day** above. The clock comes from `use-live-day.ts`, which reads it after hydration, so the server's markup matches. During the trip the card shows the event that is on or next, and before and after it the days to go and what happened.
- **Status and cost.** The dashboard uses the server's `status`, `daysToStart`, `dayIndex`, `daysSinceEnd` and `dayCount` (TRIP-5); the browser does no zone arithmetic. `selectStatusTrip` (`src/shared/trip-status.ts`) picks the trip the dashboard leads with: the ongoing one, else the next to leave. `TripHighlights` shows only the planned cost, from the DTO's budget comparison or per-currency totals, when there are prices; several currencies are never summed. `AttentionLine` counts what wants a look.
- **Event edit and delete.** Each event row has, for owners and editors, a visible three-dot menu (ARIA menu button; Tab or Escape closes it) with Edit event, Mark as reviewed (drafts only), Duplicate and Delete event. Edit event opens the event view with its title open (see [Event view](#event-view)). Delete calls `DELETE` at once, removes the row and shows a toast with **Undo** that takes focus, stays at least 10 seconds and pauses on hover or focus; Undo calls `…/restore`. A failed delete restores the row with an error. Focus then moves to the next event's menu button or the day's add row. Viewers get no menu, and the routes reject them.
- **Panels and dialogs.** Viewing, editing and creating use one right-hand panel, `SidePanel` (`components/ui/SidePanel`): an event and a new event (`EventPanel`, 820 px), the trip's details and a new trip (`TripDetails`, 600 px), and sharing (`ShareDialog`). It has a sticky bar (start content, actions, close), notices under the bar, a scrolling body and an optional sticky foot, and uses `useDialog` for the inert page, scroll lock, focus in and back, Tab and Escape; at 600 px and narrower it fills the screen. The centred `Modal` is kept for short confirmations (Delete trip, a change to or from a flight, Create this trip?) and the account settings. A dialog opened over a panel makes the panel inert until it closes, and Escape there closes only the dialog. Errors are tied to fields with `aria-describedby` and `aria-invalid`, and focus moves to the first invalid field. On close, focus returns to the trigger if it is still there, else to the element with its stable selector.
- **Motion.** CSS only, no animation library. `prefers-reduced-motion` disables all animation and transitions, including `::before`/`::after`. Scroll-reveal classes are added by script only when `IntersectionObserver` exists. Looping motion (globe pulse and ring, route dash) stops within 10 seconds of the last interaction (WCAG 2.2.2). On a day change, `animateDayEnter` (`TripPage/day-motion.ts`) runs from a layout effect: Web Animations slide and fade the timeline from the chosen day's side and stagger its first eight rows, leaving no inline styles. The map panel remounts per day; its cards use the shared `--kf-settle` keyframe. `DayStrip` scrolls only its own strip to keep the chosen day in view. Reduced motion skips all of this, including the JavaScript animations, which the global CSS rule does not cover.
- **AI drafts (CHAT-5).** `isAiDraft` (`src/shared/drafts.ts`) is the one test for the "AI draft, unverified" tag: `source = 'ai'` and no `reviewedAt`. `TripPage` counts the drafts for `DraftsNote` and sends **Mark all reviewed**, a row menu's **Mark as reviewed** and the event view's button through `sendReview` (`TripPage/review-events.ts`) with the versions on screen; the toast's **Undo** sends the returned versions back with `reviewed: false`. The event view's bar offers **Mark as reviewed** beside its menu and then **Undo review** in its place instead of a toast, because an action toast takes focus and the panel is a dialog.
- **Live updates (TRIP-11).** `useLiveRevision` (`src/lib/use-live-revision.ts`) runs on the trip page, the phone event page and the dashboard. It drives a watcher (`src/lib/live-revision.ts`, pure and on an injected clock) that asks the revision route every 3 s while `document.visibilityState` is visible and `navigator.onLine !== false` (pausing immediately offline to avoid console error noise and waking on `online`), at once on window `focus`, `online` and coming back into view, and not at all while hidden or offline. When the answer differs from the revision the page was rendered with it calls `router.refresh()` once per new revision (a page that still shows an older one is not refreshed again for the same answer, so a failed render cannot loop); a 401, 403 or 404 refreshes once, which shows sign-in or not-found, and stops; network and server errors back off from 6 s to 30 s. Saves through `api()` (`src/lib/api.ts`) record when this tab last wrote: the watcher skips a check within 1.5 s of one (the save's own refresh follows), and `TripPage` treats a data change within 2.5 s as its own. Otherwise `liveChanges` (`TripPage/live-changes.ts`) compares the old and new items by id and version (added, changed, removed, and "pinned" when only a new pin arrived), lights the changed rows and stop lines through `data-lit` for 2.4 s (not pins, whose `data-lit` React drives), and `changesMessage` writes the note, shown as a `quiet` toast that never replaces a toast with an action. The dashboard compares trip ids the same way. A refresh keeps client state; the event panel keeps its last snapshot when the event disappears (`gone`; an event just added or duplicated there isn't gone until it has first arrived), and an open value or section keeps its draft and the values it started from, so a change elsewhere to the same field comes back as `409 field_conflict` instead of being saved over.
- **Visual accessibility.** Body and label text meet 4.5:1 (secondary ink `#766A55`, not `#8A7E69`); text on vermilion uses the dark vermilion `#A63615`; form borders meet 3:1. Fonts are self-hosted.

#### Map links and pins

- **Setting coordinates (MAP-2).** Only the server sets item coordinates, and only when an owner or editor request carries a `mapUrl` that differs from the stored value and parses. A re-sent unchanged value never re-pins. Changing `map_url` to an unparseable value or clearing it clears the coordinates. The AI planner cannot supply `mapUrl` or coordinates. In the event view's Place & map section (and the add form), **Find place on map** uses the bounded Geoapify lookup and **Use this location** fills the map-link field before save. **Use as map link** still copies one of the item's `links` into `mapUrl` as a user edit. Lookup is offered only when it is configured (`placeLookup`, from `placeLookupConfigured()`).
- **Automatic pins (MAP-2).** `autoPin` (`places/auto-pin.service.ts`) runs after the response through `later` (`src/server/core/later.ts`: Next's `after`, or plain start outside a request), for: an event a person adds with a place name and no map link (`createItem`), a person's change of place name (`updateItem`; a save that keeps the name looks nothing up, so a pin removed on purpose stays removed), AI-created trips with `initialItems` (`createTrip`), AI direct-applied additions and place changes (`createItemByAi`, `updateItemByAi`, which already drops the old pin), applied AI proposals (`applyProposal`), and the one-time background backfill `POST /api/trips/{tripId}/auto-pin` (`queueTripAutoPinBackfill`, `requireTripEditor`, 15/min rate limit, `private, no-store`, bounded 30-minute `(tripId, itemId, location, destination)` attempt cache up to 50 items per call, triggered from `TripPage` via raw `fetch` so `TRIP-11` immediately picks up resolved pins). Flights are left to the airport list. `geocode.rules.ts` normalizes island aliases (`Big Island` → `Hawaii County`/`Hawaii`, `Oahu` → `Honolulu`/`Oahu`, `Maui`, `Kauai`), US state codes when `country_code === "us"`, multi-island comma/slash/plus destinations without cross-island context injection, and subset-safe shorter OSM landmark names across non-admin `result_type`s (excluding `county`, `state`, `country`, `city`, `postcode`, `street`). `autoPin` looks each distinct place name up once with `findPlaceCandidates` and the trip's destination, pacing requests 250 ms apart in the process (under Geoapify's free rate), and pins only when `placeMatches` would preselect the result (`suggestedIndex`). Each pin is its own transaction under the trip lock that re-reads the event and gives up if it was deleted, renamed or given a map link meanwhile; it stores the result as an OpenStreetMap point link with `pin_source = 'lookup'` and bumps the item and trip versions, so an open page shows it (TRIP-11). `toValues` drops an automatic pin when the place name changes and the link was left as it was; a link a person saves is theirs (`pin_source` null). A failed or unclear lookup leaves the event unpinned and logs at most `[auto-pin]` with the error tag.
- **Cleaning.** On save the server strips tracking parameters (`utm_*`, `g_ep`, `g_st`, `entry`, `authuser`, `shorturl`, `ved`, `ei`, `sca_esv`, `fbclid`, `gclid`) and rejects non-https links and links with user information. A link over 2,048 characters after normalization is a field error.
- **Pasted coordinates.** The map-link field also accepts decimal latitude and longitude separated by a comma and/or spaces, optionally in parentheses (`35.0116, 135.7681`, `(35.0116 135.7681)`); degrees-minutes-seconds are not accepted. `mapLinkFromInput` turns them into `https://www.google.com/maps/search/?api=1&query=lat,lon` before cleaning and parsing, so the stored value is always a link. Out-of-range values are left as text and rejected as an invalid link. The form hint says live whether the value will pin.
- **Parsing.** `src/shared/map-links.ts` serves both server and form preview. It reads `!3dlat!4dlon`, `mlat=&mlon=`, `#map=z/lat/lon` and `ll|q|query|destination=lat,lon` before falling back to `@lat,lon`, so an explicit Google venue point wins over the camera center. `sll` is search context and never becomes a pin. Parsing decodes once, range-checks and never performs I/O. Only Google Maps, Apple Maps and OpenStreetMap hosts are parsed. Amap and Baidu links (GCJ-02/BD-09) and shortened links (`maps.app.goo.gl`) give no coordinates and are never resolved.
- **Provider label.** `mapProvider` is a pure function of the WHATWG-parsed URL with exact, case-insensitive hostname matching: `google.com`, `www.google.com` and listed Google ccTLDs with a path starting `/maps`; `maps.google.<tld>`; `maps.app.goo.gl`; `maps.apple.com`; `openstreetmap.org`, `www.openstreetmap.org`; `amap.com` and its subdomains; `map.baidu.com`. Anything else shows its punycode host, so `google.com.evil.example` is labeled by that host.
- **Airport pins.** A flight's arrival pin (`item.coordinates`) comes from the bundled airport list (IATA code to point) at read time, only when the item is `manual`, a reviewed AI draft or `booked` and the arrival code is known. Both `flightDetails.departure.coordinates` and `flightDetails.arrival.coordinates` also populate from the bundled airport list at read time (`items.mapper.ts`) so flight endpoint coordinates are available without external calls. None are stored.
- **Opening a link.** An item's saved map link opens on click; otherwise a Google Maps search URL is built from the encoded place text (PLAN-4).

#### Day map

- **Vector day map & bundled fallback.** `MapPanel` dynamically loads `DayMapStage` (`next/dynamic`, `ssr: false` with a `400 / 340` aspect-ratio placeholder for `CLS = 0`), and `DayMapStage` lazily loads `DayMap` (`countries-10m.json`, ~3.7 MB) in its own `next/dynamic` chunk ONLY when fallback mode is active so online visitors download neither fallback coastlines nor `maplibre-gl` in the initial bundle. `VectorDayMap` (`MapPanel/VectorDayMap/`) renders an interactive MapLibre GL vector basemap using `buildThemeMapStyle` (`Paper`, `Instrument` with `#161614` + `#FF5A1F` high-contrast route, and `Archipelago` with zoom-gated road casings, configured from server runtime `VECTOR_TILE_URL` / `VECTOR_GLYPHS_URL` or `NEXT_PUBLIC_*` fallbacks via `vectorMapConfig()`, defaulting to OpenFreeMap with verified `Noto Sans` fonts) and `vectorMapTransformRequest` (`credentials: "omit"` per `ATLAS-7`; `src/proxy.ts` allows those HTTP(S) origins in `connect-src` and `blob:` in `worker-src`/`child-src`). Fetching public `(z, x, y)` tiles exposes only the viewed tile area and browser IP to the tile host while keeping all trip data private. On single-day views, `withDayStayAnchor` (`src/features/trips/trip-days.ts`) prepends a `stayAnchor: true` stop for the day's first pinned continuing stay (`PLAN-6`, rendered with a `BedIcon` badge on `PathStrip` and `VectorDayMap`) whenever the day does not already contain it, begin with an arriving flight, or start within `0.03 km`, routing the morning leg for map/strip display while omitting `prev.stayAnchor` legs from `driveDurations` (`PLAN-8`). Same-day non-flight route trails update in place via GeoJSON without recreating the WebGL instance on event edits; on **Whole trip**, `buildMapLegPlan` (`MapPanel/map-legs.ts`) also requests `0.03–180 km` non-flight cross-day legs from `/api/routes/legs` and renders `interDay: true` connectors at `0.78` opacity only when `routed === true`, `distanceKm <= straightKm * 4 + 25`, and no polyline step jumps `> 15 km` across open water/ferries, while `buildWholeTripFlightArcs` populates the `flight-arc` GeoJSON source (`flight-arc-line`, `[5, 4]` dashed, width `2`, opacity `0.72`) and midpoint plane markers for `20–1,600 km` regional flights whose endpoints are within `800 km` of `framedStops`, keeping `PathStrip`, `StopList`, distance totals, and `PLAN-8` `driveDurations` strictly same-day; `<html data-theme>` changes hot-swap styles seamlessly. Numbered markers (`clusterPins` merging whenever `dist < rA + rB + 4` iteratively, labels offset `r + 8 px` from center), `SAME_VENUE_KM` (`0.15 km`) venue dialogs (distinguishing spreadable `> 0.05 km` clusters as **Nearby** with a 1-click **Zoom in** `fitBounds` button up to `maxZoom: 16` vs **Same place**), corner-cleared `edgePointers` (`framedStops`), asymmetric corner-safe `fitPadding`, scale bar, north arrow, `+`/`−`/`Reset view` controls, and `focus: MapFocusStore` street/neighborhood `flyTo` (`~1–2 km`, never triggered by hovering `[data-pin]` / `[data-vector-map]` markers via `pointing.ts`) preserve full parity with the offline fallback (`MAP-3`–`MAP-5`). When `navigator.onLine === false`, WebGL is unavailable, or the vector source errors before loading tiles, `DayMapStage` switches to `DayMap` (`Offline map · bundled coastlines`).
- **Outline fallback map.** `DayMap` is an SVG drawn from bundled geography with no map-service request. `DayMap/geography.ts` loads `world-atlas/countries-10m.json` once and derives both `land` (via `topojson-client`'s `merge()`) and internal `borders` (eliminating the duplicate `land-10m.json` bundle); the SVG paints the clipped outline's exterior as water over a theme-matched land layer (Paper double-line coast & vintage graticule, Instrument dot-matrix land & orange route, Archipelago sand-and-green islands with sea waves & dotted trail via `DayMap.module.css` role tokens). City labels come from `src/data/map-cities.json` (rank 0–7 places derived from the Natural Earth catalog), chosen by the view's width in kilometres (`cityRankLimit`: every rank up to 80 km across, then fewer, down to rank 2 beyond 7,000 km), at most ten, and placed clear of pins, labels and edge pointers.
- **Start view and projection (MAP-3).** `DayMap/framing.ts` decides, as pure functions. `framedStops` keeps the stops on the ground less outliers (more than `FAR_KM` 2,500 km from their median and over six times the 80th-percentile distance), adds flight arrivals within 300 km of one of them, and falls back to the flights when nothing else is pinned. One local equirectangular projection places outline and pins: x = lon · cos(lat0), y = −lat, with lat0 the framed stops' mean latitude, longitudes unwrapped and the projection rotated around their median longitude, so a day across the antimeridian stays compact, in a 400 × 340 view box. `homeSpans` gives the fit (with its 56-unit padding and 40 more for labels) a width of at least `HOME_MIN_KM` 8 km; then, when no town is inside 80% of the view, widens around the same middle to the narrowest view holding one, up to `CONTEXT_MAX_KM` 40 km, or to the full 40 km for a single place (`closestPlacesKm` is Infinity), but never past the width at which the two closest separate places (more than 150 m apart) would be 24 units apart. Geometry is clipped to the pan range, half a map beyond the start view on each side; stops outside it are not drawn but pointed at by `edgePointers`, which puts each on the view's edge inset 24 px along the ray from its middle, merges pointers within 44 px (also across ±180°), and `compass` names its direction for assistive technology. Distances on the pointers are haversine from the nearest drawn stop.
- **Interaction.** Zoom is a view-box scale from 0.5× (twice the initial width) down to a view 1 km across (`MANUAL_MIN_KM`, or a quarter of the start view when that is narrower), with clamped panning. The camera alone never goes tighter than `LOOK_MIN_KM` 6 km; a stop beyond the map resolves to `FRAMED`, so it lights its pointer and the map stays. Coordinates keep four decimals, so pins and routes stay put when zoomed in a few hundred times, and the background grid is dropped past 16×. Pins counter-scale to keep their size. Labels are collision-tested in screen space against stops and other labels. Pins within 14 screen pixels merge into one marker listing their numbers ("1·2·5", or "2+3" when longer than five characters); activating it glides to `fitView` of its stops when any two are more than 150 m apart (so it parts them), and otherwise opens a list of those stops (a `role="dialog"` popup with focus on its first entry, closed by Escape, an outside press, focus leaving, panning or zooming), and each entry goes to its event. The wheel zooms only when the zoom can change and otherwise scrolls the page; touch uses `touch-action: pan-y` with two-finger pinch; **+**/**−** buttons give keyboard and switch access. Pins are `role=button` and respond to Enter and Space; a pin, an edge pointer and a stop-list name open the event view.
- **Highlight zoom (MAP-5).** `TripPage`'s hover and focus handler already lights a stop's row, stop-list line and pin through `data-hl`; it now also publishes what is pointed at, a stop (a row or stop-list line, not a pin) or a day (`data-hl-day` on a day heading, a stop-list day label or a day tab), to a small store (`MapPanel/map-focus.ts`) rather than React state, so pointing never re-renders the page. The rules live in `MapPanel/pointing.ts`: the pointer reaching anything that points at nothing clears the focus (an element removed from under the pointer never reports leaving), moving within an element isn't leaving it, a touch screen's mouseover is ignored, and focus counts only when it is `:focus-visible`, so the focus a click leaves on a row can't hold the map zoomed. `DayMap` watches it with a camera director (`DayMap/camera-director.ts`, on an injected clock so it is tested without a browser): resting 200 ms (120 ms between targets) starts a flight from wherever the camera is, leaving for 320 ms eases the view out to 2.5 times as wide around the same place (`relaxView`, never wider than the start view) and leaves it there, the pointer on the map holds the view until it leaves (`hold` and `release`, from `pointerenter` and `pointerleave`; an easing out already under way is not restarted), and any zoom, pan or grab takes over. Nothing sends the map back to the whole trip but **Reset view**, which asks the director for a smooth flight there (`glide`), so a trip with one stop on the far side of the world isn't zoomed out to its whole extent each time a highlight ends. A flight (`DayMap/camera.ts`) follows van Wijk and Nuij's smooth zoom-and-pan path, eased, for 0.45 to 1 s by its length, with the path's zoom-out parameter at 0.9 rather than the paper's √2, so the view zooms out to about 40% of the distance instead of all of it (the flight from Oʻahu to the SFO stop on the Hawaii test trip reached 28% of the start view's width, against 69%), and each frame is committed with `flushSync` from `requestAnimationFrame`, so pins, labels and clusters keep step with the map. Where to look is `viewOnStop` (centred, at most 20 km across, tight enough that the nearest other place is 21 px away on screen, never wider than the view the camera has if that is tighter) and `viewOnDay` (the day's stops with the usual margins, at least 20 km across); neither moves a view that already shows the target (the director then does nothing, and doesn't ease out while it stays highlighted). The marker that holds the highlighted stop lights from the store, so it stays right as markers regroup. Touch screens (no hover), pins and a map scrolled out of sight don't move the map, and reduced motion applies each view at once. In headless Chrome on the Hawaii test trip a flight held 60 frames per second at 1× and 2× pixel density, and about 30 under a 6× CPU slowdown, where it keeps its duration.
- **Lines and distances.** Route lines join consecutive non-flight stops of the same day; flight legs are excluded from lines and distances. Distances use haversine (R = 6371 km) and are labeled straight-line. The scale bar shows the largest round distance (10 m to 500 km) under about 90 px. The numbered `StopList` below the map is the text equivalent of every pin; each stop's name is a button that opens its event.
- **Road route (MAP-9).** With `GOOGLE_MAPS_EMBED_API_KEY` set, `MapPanel` shows an Outline/Road route switch on a day tab with pins. Outline is the default; the Google iframe mounts only when Road route is clicked. `GoogleRoadMap` uses Embed API directions mode (driving or walking) in itinerary order, at most 20 intermediate stops (22 points) per frame, with a segment selector when flights or long days split the route. A flight arrival may start the next ground segment, but no route crosses a flight. Stops are sent as coordinates, except an airport-pinned flight arrival, which is sent as `HNL airport` so Google labels the airport rather than the nearest building. One stop uses place mode. The frame uses `referrerpolicy="origin"`; Google owns its markers and zoom. Changing days remounts `MapPanel` and returns to Outline. The app calls no Routes API, stores no route result, and does not treat straight-line distances as road distances.
- **Google Maps hand-off.** Built in the client for a single day: `https://www.google.com/maps/dir/?api=1&origin=…&destination=…&waypoints=…`, coordinates to five decimals, URL-encoded, at most eight waypoints (the first 10 stops; the UI notes when stops were left out); one stop uses the search form. The link reads **Google Maps ↗** with the accessible name "Open this day in Google Maps", and a note under the map says it opens this day's pinned locations. It is a plain link with `rel="noopener noreferrer"`.

### Event view

- **Side panel & docked desktop pane (TRIP-10).** Clicking an event row, a booking task, the sky card, a map pin or a stop-list name, or arriving with `?event=`, opens `EventPanel` through `SidePanel` (`components/ui/SidePanel`). On desktop (`>= 1,320 px`, or `1,061–1,319 px` when AI Planner is closed), `EventPanel` uses `presentation="dock"`—an inline sticky non-modal pane beside the itinerary (and between the itinerary and docked AI Planner at `>= 1,320 px`) with no backdrop scrim or `inert` background, Escape-to-close when focus is inside, active-row highlighting (`data-selected="true"`), and seamless switching between events or Add to itinerary through `useTripPanels`'s `guardRef` (settling in-flight saves, asking about unsaved edits, and flushing notes before switching). At `1,061–1,319 px` with AI Planner open, and at `601–1,060 px` (and always for `TripDetails` and `ShareDialog`), `SidePanel` uses `presentation="panel"` with `useDialog` (inert page, scroll lock, Tab trap, Escape, focus return, exit animation). Previous and Next follow the current tab's order. The bar's menu duplicates (the copy opens in the panel) or deletes (the panel closes, then the delete's Undo toast follows).
- **Event page (phones).** Below 601 px, event actions navigate to `/trips/{tripId}/items/{itemId}`, which reuses `EventPanel` content without modal behavior. The page checks trip read access and returns 404 for a missing or inaccessible item; mutations keep the owner checks in the API.
- **Editing in place.** The view is the editor (see [Field-level saves](#field-level-saves)). `EventTitle` and `EventProperties` (type, booking with its book-by date, planned price) are values that save on their own; `WhenSection` (or `FlightSection`) and `PlaceSection` are sections with their own Save, built from `WhenFields`, `FlightFields` and `PlaceFields`, which the add form (`NewEvent`) shares. A move to another day, a booking change and a removed pin offer Undo in the status line rather than a toast. Choosing a type across flight opens a confirmation, then saves with `confirmTypeChange`. **I checked this price** saves the AI price unchanged with `confirmPrice`. Add to itinerary shows `NewEvent` in the same panel: the same sections, all open, submitted once with `POST`; on success the panel shows the new event and its address follows.
- **Notes (MAP-8, TRIP-10).** Notes save through `PATCH …/notes` 800 ms after typing stops, on blur and on close. A `409` stops further saves and keeps the text. After a failed save, leaving through Close, Escape, the faded page, Previous/Next, the bar's menu or the phone page's return asks **Stay** (focused; Escape also stays) or **Leave without saving**, so a conflict or an unreachable server never traps the owner. A successful save refreshes page data so the row and version stay current. A newer version of the event arriving by live update (TRIP-11) is taken on when its notes are the ones last saved here; when its notes changed and nothing unsaved is typed, the field shows them; and every save sends `baseNotes` (the notes last saved or shown), so the server accepts it over a version it hasn't been shown yet when only other fields changed. Only notes changed on both sides end in the `409` stop.
- **Embedded Google map.** With `GOOGLE_MAPS_EMBED_API_KEY` set, the panel embeds `https://www.google.com/maps/embed/v1/place`, or `/directions?mode=flying` for a flight with both airports, built by `embedTarget`/`googleEmbedUrl`. Priority: flight route, one airport, the owner's pin, then the place name with the trip destination appended when the name does not mention its first part. The frame uses `referrerpolicy="origin"` (the app's global policy is `no-referrer`, and the key's site restriction needs a referrer) and a sandbox allowing scripts, same-origin and popups. It loads only when a panel opens, for owners and viewers. Without a key the panel shows the event without a map.

### In-App AI Planner

Integrated AI trip planner (`CHAT-1`–`CHAT-7`), combining migration `0015_ai_chat`, `aiConfig()`, the `src/server/modules/ai/` provider adapter and tool loop, `/trips/new` split workspace, and the expandable trip-page dock with on-trip proposals.

- **Provider adapter (`src/server/modules/ai/provider.ts`):** Configured by `aiConfig()` in `src/server/core/env.ts` (`AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` defaulting to `"gpt-5.4"`, and `AI_API_MODE` defaulting to `"responses"` for `${AI_BASE_URL}/responses`, or `"chat"` for `${AI_BASE_URL}/chat/completions`, e.g., `CLIProxyAPI` proxying ChatGPT). Uses native Node `fetch` + typed SSE parsing (`ReadableStream`) with `AbortSignal.timeout(60_000)`, truncated-stream detection (`upstream_truncated`), and client-abort propagation. When `AI_BASE_URL` is blank or invalid, `aiConfig()` logs a safe error and returns `null` so manual planning always works without crashing pages.
- **Context builder (`context.ts`):** On every turn, builds a fresh structured snapshot of the current trip (details, dates, time zone, budget, all live items with IDs/versions/times/places/prices/booking status, and pending proposals) alongside recent persisted messages (`trip_chat_messages`).
- **Tool loop (`chat.service.ts`, max 6 steps, or 10 when Gmail is connected):** Exposes domain-validated tools:
  1. `apply_small_change` — Direct-applies at most 1 low-risk change per turn on an existing trip (`add_item` for a single event or `update_item` via `applyAiPatch` + `updateItemByAi`). Hard-locked server-side for the remainder of the turn once either `search_gmail_bookings`/`read_gmail_message` runs OR a `bookingAttachment` (`BOOK-7`) is present (`email_read_direct_apply_locked`), and rejected for a second direct change (`direct_apply_limit`), `Booked`, deletion, or trip-detail edits. Returns an Undo receipt; schedules `autoPin` server-side via `later`.
  2. `propose_changes` — Stages a validated proposal row in `trip_proposals` (`{ summary, ops[] }` with `set_trip_details` [owners or `/trips/new` only], `add_item`, `update_item`, `delete_item`). Every op is validated with `itemInputSchema`, `scheduleErrors`, and `applyAiPatch` before storage; validation errors are returned in the tool result so the model self-corrects in the same turn. Only when citing a `messageId` read via `read_gmail_message` in the current turn (`emailEvidence`) or an attached booking document on the turn (`uploadEvidence`, via `sourceMessageId: "uploaded-booking"` or `fromUploadedBooking: true`) may an op on `/trips/[tripId]` carry server-populated `emailVerifiedBooking` (`booked` [enforcing `FLIGHT-2`] / `quote` / `confirmationRef`, without adding Gmail deep links for uploads).
  3. `search_gmail_bookings` (max 5/turn) and `read_gmail_message` (max 8/turn) — Exposed only when `getGmailStatus(db, actor.userId).status === "connected"`. Headers, search snippets, and email bodies are scrubbed and length-clamped (`scrub.ts`) and wrapped in `<untrusted_email_content>` tags; when attachment MIME parts include PDFs (`GMAIL-7`), `read_gmail_message` fetches up to 3 PDF attachments (`<= 2 MB` each) in memory (never written to disk or PostgreSQL), runs pure-TypeScript + `node:zlib` text extraction (`pdf-text.ts`), scrubs the extracted text via `scrubSensitiveText`, and includes bounded excerpts inside the email block. Mid-turn `GmailExpiredError` marks DB status `expired` and emits SSE `gmail_expired`.
- **Live tool-step progress (`CHAT-8`):** `aiStreamEventSchema` defines `{ type: "tool_status", step: "searching_gmail" | "reading_email" | "applying_change" | "staging_proposal" | "updating_draft", detail, count?, total? }`. Both `runTripChatEngine` and `streamDraftChatTurn` emit a `tool_status` SSE frame before tool execution (`read_gmail_message` increments `count` sequentially) using static/counter-only strings, never embedding email addresses, subjects, senders, queries, or body text.
- **Detached background runs (`CHAT-9`, `CHAT-10`, `run-manager.ts`, `draft-run-manager.ts`, `0020_ai_background_runs`, `0021_draft_ai_runs`):** Both trip AI turns (`trip_ai_runs`) and `/trips/new` draft AI turns (`draft_ai_runs`) execute asynchronously under a server-owned `AbortController` (5-minute safety timeout) with live state and bounded replay buffers stored in `globalThis.__fnAiRuns` / `globalThis.__fnDraftAiRuns`. Partial unique indexes (`trip_ai_runs_one_running_per_trip`, `draft_ai_runs_one_running_per_user`) return `409 ai_run_in_progress` on concurrent sends. After a process restart, `reconcileOrphanedAiRuns` and `reconcileOrphanedDraftRuns` mark stale/orphaned `running` rows `failed`. Client disconnect only unsubscribes the SSE listener: `GET .../stream` replays buffered progress/text/proposals (with 15 s post-finish cache), `POST .../cancel` stops explicitly, trip runs bump `trips.version` (`TRIP-11`), draft runs persist updates atomically via `applyProposalOpsToDraftState` into `user_trip_drafts`, and Gmail/booking-attachment trip runs enforce strict creator isolation on stream reconnect (`403` for non-creators).
- **Proposal application & privacy (`proposal.service.ts`, `chat.service.ts`, `GMAIL-8`, `CHAT-11`, `BOOK-7`):** Pending proposals carrying any `emailEvidence` or `uploadEvidence` op (`hasVerifiedBookingEvidence`) are visible only to `created_by_user_id` (`getTripChatState` and AI context loading filter them out for other trip members, and `applyProposal`/`dismissProposal` return `403` for non-creators). Applies all pending ops, one `opId` (with optional `override`), or a subset `opIds[]` (with optional `overrides` map across `add_item`, `update_item`, `set_trip_details`, `add_checklist_items`, `add_ideas`, `promote_idea`, and verified booking/paid flags) atomically under the trip row lock (`404` if none of `opIds` match, idempotent skip for already-settled ops in the subset, `appliedItems?: PlanItemDTO[]` returned for immediate reconciliation). Verifies `current.version === baseVersion` on every `update`/`delete` and returns HTTP `200` with `conflicts[]` on stale manual-edit conflicts (auto-dismissing ops whose target item was deleted; `409 item_cap` only if exceeding 250 items), enforces `owner` role only when `set_trip_details` is included in the applied `targets`, sets `price_source = 'owner'` and `reviewed_at = now` on user-confirmed email/upload-verified quotes/bookings (ordinary AI ops stay `price_source = 'ai'`, `estimate`), supports `recordPaid: true` on verified `quote` items, bumps trip version on apply or dismiss, and schedules `autoPin` for pinned candidates. On the trip page, `buildProposalView` (`proposal-view.ts`) reflects local `stagedEdits` and organizes 2+ pending ops into visual-order `overviewGroups` (**Trip details**, chronological **Day**, **Undated**, **Ideas**, **Prep checklist**) rendered in `ProposalOverview` with `Edited` badges, jump pills, per-item apply/dismiss controls, and per-group `{ opIds, overrides }` batch actions.

### User theme

THEME-1 to THEME-3; the look of each theme is in [Themes v1](themes-v1.md).

- **Stored on the account.** `User.theme` holds `paper`, `instrument` or `archipelago` (default `instrument`). The account module reads and writes it (`account.repository.ts`, `account.service.ts`); `PATCH /api/account/theme` validates with zod and updates only the caller's row.
- **Applied on the server.** The root layout resolves the theme for the request (the session's user's `theme`, through a per-request cached helper in `src/server/auth/session.ts`; `instrument` when signed out or on any error) and renders `<html data-theme="…">`, so the first paint is right and nothing flashes. `:root` in `tokens.css` carries Instrument's tokens as a fallback so bare Next.js error shells without `data-theme` stay themed. No theme is kept in a cookie or browser storage.
- **Switched on `/settings`.** `ThemeProvider` (`src/components/layout/ThemeProvider`) owns the active theme in the browser; `ThemePicker` inside `/settings` renders the accessible WAI-ARIA `role="radiogroup"` (`data-theme-switch="settings"`). Picking a theme queues a serialized, coalesced `PATCH /api/account/theme` (`theme-save.ts`), preloads and waits for the target theme's `@fontsource` faces via `document.fonts.load` (`theme-fonts.ts`, capped at 400 ms, started early on hover/focus), and updates `document.documentElement.dataset.theme` inside `document.startViewTransition` when motion is allowed and the tab is visible. A failed save shows a quiet status toast in `#header-toast-slot` with **Try again**, returning focus to the checked theme radio on `/settings` (or the Account menu button if navigated away).
- **Fonts.** Every theme's `@fontsource` faces are imported once in the root layout; the server also emits `<link rel="preload" as="font" type="font/woff2" crossorigin>` only for the active theme's display and body/label faces, paired with metric-matched `* Fallback` `@font-face` declarations scoped to `latin`/`latin-ext`.

### Sign-in, account, `/settings` and sharing screens

- **Sign-in shell.** The only public screen offers **Continue with Google** and, when set up, **Continue with Apple** (with Apple's mark) and **Continue with WeChat** (ACCESS-9), in that order, WeChat first inside WeChat's browser. States: ready; redirecting; denied; `OAuthAccountNotLinked` refusal; invitation landing; and wrong account. Post-sign-in redirects go through `safePath`, which accepts only same-origin paths.
- **Header & Account menu.** `AppHeader` shows the logo, `Atlas` link (hidden on narrow phones), and `AccountMenu` avatar — no theme switch in the header. `AccountMenu` shows name, email (when present), trip counts, **Settings** (`/settings`), and **Sign out**. `PrivateLayout` does not query `Account` providers on every page load.
- **Settings page (`/settings`).** Single-column screen (`src/features/settings/SettingsPage/`) with back link (**← All trips**), `Settings` heading, **Appearance** (`ThemePicker`), **Gmail bookings** (`GmailSection`: status tag, connected Gmail address, read-only privacy/AI-provider notice, **Connect Gmail** / **Reconnect Gmail** / **Disconnect**, and `?gmail=` feedback banner), **Sign-in methods** (shown when Apple or WeChat is configured, with Google + configured providers and `ACCESS-12` email note), and **Account** (identity summary + **Delete my account** button opening `DeleteAccountDialog`, which loads `GET /api/account/owned-trips`, settles owned trips, requires typing `DELETE`, and returns focus to the trigger button on close).
- **Share dialog (owners, ACCESS-11).** Shows the ACCESS-8 notice, **By email** / **By link**, role picker (viewer default), single-use link (emailed when SMTP is configured or copied once), and member list with role pickers, **Revoke**, and **Create new link**.
- **Delete trip (owner).** A danger action in Trip details requiring the user to type the trip title (DASH-5).
- **Controls follow the role**: `canEdit` (owner or editor) shows event editing, booking, notes, and AI Planner controls; `canManage` (owner) shows edit trip, share, globe-point editor, cover, and budget hints; viewers see read-only screens.

### Sharing and invitations

- **By link.** `POST …/invitations` with a `label` instead of an `email` creates an entry with no address, for someone the owner will message themselves (a WeChat contact, say). It returns the link once like any other, sends no email (`delivery: "off"`), and the entry is accepted by whoever opens the link first, signed in with any provider, with no address to compare: the link is the only credential, so it is single-use and expires in seven days, the dialog says whoever opens it first joins, and the list shows who did (`joinedAs`) so the owner can revoke a wrong person. `POST …/invitations/{invitationId}/link` gives such an entry a new link (an email entry is sent again instead; an accepted one is refused with 409).
- **Link.** `POST …/invitations` returns `/invite#<token>` once: 32 random bytes as base64url, stored only as a SHA-256 hash with a seven-day expiry. The fragment keeps the token out of server logs and `Referer`. A lost link is replaced with **Create new link**, which rotates token and expiry in the same row.
- **Email.** With `SMTP_URL` and `MAIL_FROM` set, `POST …/invitations` emails the invitation after the grant is committed, through Nodemailer (`src/server/core/mail.ts`, with short connection timeouts so an unreachable server fails in seconds). The message (`invitations.email.ts`) has a text and an HTML part, names the trip, the sender (their Google name, or their address when they have none) and what the role allows, carries the link and expiry, and sets `Reply-To` to the owner. The HTML part is a full document in the app's paper, ink and vermilion: a "Field Notes" wordmark, the trip title as a serif headline, a ticket of four fields under a dashed tear line (invited by, your role, the Google address to sign in with, the expiry), an **Open the trip** button, the link written out, and the fine print. It is built from tables with inline styles (plus one media query that stacks the ticket on phones) and system font stacks, with a hidden preview line, so mail clients show it alike. It has no images, style sheets, web fonts or tracking, so opening it loads nothing; its only links are the invitation. The trip title and sender name are user text: control characters become spaces, so neither can add a header or recipient, and the HTML part escapes them. A send failure never fails the request: the grant exists and the response says `delivery: "failed"`, so the dialog shows the link to copy; the log gets only the error's class and code. Because a second link would rotate the token and break the one just emailed, a new link for a pending person within 60 seconds of the last is refused with 429 (a role change leaves the link alone and is not limited). The recipient is the address the owner typed, lowercased; the server does not check that its owner controls it, because the link still works only for a matching Google account.
- **Staging.** `/invite` reads the fragment, replaces the address with `/invite`, and posts the token to `POST /api/invitations/stage`. That sets a 15-minute `HttpOnly`, `SameSite=Lax`, `Path=/` cookie holding the hash in hex: `__Host-fieldnotes-invite` (with `Secure`) on HTTPS, `fieldnotes-invite` on `http://localhost`. The root path lets it survive the OAuth callback. Only invitation endpoints read its value; the sign-in page checks only that it exists. Handlers use the Cookie and Set-Cookie headers directly, so route tests exercise it. Invitation pages send `Referrer-Policy: no-referrer` and load no third-party content.
- **Acceptance.** A signed-in visitor is accepted at once and sent to the trip; others see the landing with the sign-in buttons, returning to `/invite`. `POST /api/invitations/accept` locks the row by token hash and compares the `emailKey` of the invitation's address with that of the account's stored `User.email`; an invitation by link has no address and admits whoever presents it. The sign-in gate verified that email with Google or Apple at account creation, and Auth.js does not refresh it, so an account whose address later changed must be invited at its original address. A mismatch leaves the invitation pending and the cookie in place; **Switch Google account** signs out and reopens the account chooser. If the sign-in gate refuses a new identity while an invitation is staged, the sign-in page shows the wrong-account state and switching returns to `/invite`. Success clears the cookie. No state shows the trip, owner or invited email.
- **Reuse.** The bound account can stage an accepted link again and land on the trip. If the success redirect is lost, the grant appears on the dashboard, and a remaining cookie repeats acceptance idempotently. Every other account, and every unknown, malformed, expired, replaced or revoked link, gets `invitation_invalid`: the page says the link is no longer valid and to ask the owner for a new one.
- **Revocation** blocks the next request and removes the trip from that person's dashboard. An already rendered tab keeps its content until navigation.

```text
pending --verified matching email before expiry--> accepted
pending --owner revokes-------------------------------> revoked
pending --expires_at passes---------------------------> expired (derived)
pending/expired/revoked --owner reissues--------------> pending with new token
accepted --owner revokes------------------------------> revoked
```

Acceptance is a conditional update in a transaction, so two concurrent accepts cannot bind one invitation to two users.

## 6. Security and privacy

### Authentication and authorization

Roles are per trip: a trip's creator is an **owner** while still on the allowlist; everyone else needs an accepted grant bound to their `User.id`, whose role is **viewer**, **editor** or **owner**; an **anonymous visitor** sees only the sign-in and invitation pages. The allowlist is account-level and by email: it decides who may create trips (including `/trips/new` and draft AI chat), so an account with no email (WeChat only) is never on it.

**Sign-in gate** (`src/server/auth/sign-in-gate.ts`, a plain function so it can be tested without Auth.js):

- Use an email only when the provider vouches for it (`verifiedEmail` in `identity.ts`): Google's `email_verified === true`; Apple's `email_verified` (a boolean, or the string "true") unless the person hid the address (`is_private_email`, or an `@privaterelay.appleid.com` address). WeChat has none. Never trust a request-supplied email. Normalize by trimming and lowercasing only.
- Look up `(provider, providerAccountId)` in `Account` before Auth.js creates or links a user. A new account with a verified email (Google, or Apple sharing its address) needs it on the owner allowlist or on a pending invitation, or needs a staged invitation by link that is still pending and unexpired (the gate reads the staging cookie's hash). Google's email must still be verified there, so an unverified address can never become `User.email`. A new account with no email to rely on (WeChat; Apple when the person hid it, or when Apple did not vouch for it) needs a staged invitation by link that is still pending and unexpired, and no address is stored for it.
- An already linked Google, Apple or WeChat subject may always reauthenticate, even after an email change or revoked grants. That gives account access only (for example, to delete the account), never trip access.
- Someone already signed in (the gate reads the session cookie and finds a live `Session`) may connect another method to their own account: Auth.js links the new subject to the session's user, or refuses with `OAuthAccountNotLinked` if it already belongs to another account, which the sign-in page reports without changing anything. Connecting a verified Google account, or an Apple account sharing its address, to an account with no email gives it that address (`events.linkAccount`, never replacing one, ignoring an address another account holds).
- A different subject is never linked by email. An Apple sign-in whose shared address already belongs to an account that has no Apple link, for instance a Google account, is refused with `OAuthAccountNotLinked`; the sign-in page says to sign in the way the person did before and connect Apple from the account menu.

**Auth.js.** Database sessions. `AUTH_URL` defaults to `APP_ORIGIN`, so callback URLs never come from the request's `Host` header. The configuration is built in `src/server/auth/config.ts` (so it can be tested without Next.js) and handed the request's cookies for the gate. It is built per request, and the sign-in callback keeps the provider's claims for the `linkAccount` event, because Auth.js hands the event only its mapped profile, which lacks `email_verified`.

**WeChat** (`src/server/auth/wechat.ts`). Written out rather than taken from Auth.js's built-in provider, to get three things WeChat needs right. The authorization address ends in `#wechat_redirect` (kept after the query Auth.js adds). WeChat's token endpoint is a GET with `appid`, `secret`, `code` and `grant_type`, so a custom fetch rewrites Auth.js's POST and turns WeChat's `text/plain` JSON, and its errors sent as a 200 with an `errcode`, into answers Auth.js understands; the response, which holds the access token, is never logged. And the account is identified by `unionid` when WeChat gives one (it does for a website app, and for an official account bound to an Open Platform account) and by `openid` otherwise. `AUTH_WECHAT_PLATFORM` chooses `OfficialAccount` (the default: authorization at `/connect/oauth2/authorize` with `snsapi_userinfo`, which works only inside WeChat's own browser and is what a WeChat test account provides) or `WebsiteApp` (`/connect/qrconnect` with `snsapi_login`, a QR code for a desktop browser, which needs an approved Open Platform website app). Neither WeChat's token nor its avatar is stored (`account: () => ({})`, no image). The sign-in page and the invitation page show WeChat first when the User-Agent contains `MicroMessenger`. The `form-action` CSP lists WeChat's authorization host so the sign-in redirect is allowed.

**Apple** (`src/server/auth/apple.ts`, `apple-return.ts`). Auth.js's built-in Apple provider (OIDC against `https://appleid.apple.com`, `scope: "name email"`, `response_mode: form_post`, state and nonce checks), with four changes.

- *The client secret is a token the app signs.* Apple takes no static secret: `client_secret` is an ES256 JWT (`iss` the Team ID, `sub` the Services ID, `aud` Apple, the key's ID as `kid`) signed with the `.p8` key. `appleClientSecret` signs one from `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID` and `AUTH_APPLE_PRIVATE_KEY` (the PEM, with `\n` for its line breaks, or just its base64 body); it is valid for an hour and reused for half of that. The key stays on the server. One that can't sign hides the button and logs why once, instead of failing every page.
- *Apple's callback is a cross-site POST.* With `form_post`, Apple's page submits the result to `/api/auth/callback/apple`, and browsers withhold `SameSite=Lax` cookies from a cross-site POST: the session cookie (needed to connect Apple to a signed-in account), the invitation staging cookie and Auth.js's callback-URL cookie would all be missing; only the state and nonce cookies arrive, because Auth.js sets those `SameSite=None; Secure` for `form_post`. The route therefore answers that first POST with a page that holds the form's fields and submits them straight back to the same address with `?bounce=1`; the browser counts that request as same-site and sends every cookie, and Auth.js sees an ordinary callback. Nothing is stored or logged in between. The page is `no-store`, escapes every value, caps the body at 16 KB and runs one script under the request's CSP nonce (a **Continue** button covers a browser that won't run it). A request already carrying the marker goes straight to Auth.js: sending one from another site gains nothing, because the state cookie still has to match.
- *Apple's email.* The claims carry `email`, `email_verified` and `is_private_email`, each as a boolean or the string "true". `verifiedEmail` returns an address only when Apple vouches for it and the person did not hide it, and both the gate and the provider's `profile()` use it, so a relay address never becomes `User.email` and such an account is admitted like a WeChat one: by an unused invitation by link.
- *The name.* Apple sends it once, in a `user` form field the first time the person approves the app, and not again unless they stop using Apple for this app in their Apple ID settings; a sign-in the gate turns away still uses that one chance. The account's name is that name when it came, and empty otherwise (the account menu then shows the email, or "You"). The provider's own mapping would throw on a `user` field without a name, so `profile()` is replaced.

The account is identified by Apple's `sub`, stable for the developer team. Neither Apple's tokens nor an avatar are stored (`account: () => ({})`, no image). The `form-action` CSP lists Apple's authorization host. `APPLE_ORIGIN` exists only to point a test at a stand-in for `appleid.apple.com`.

**Access checks** (`src/server/auth/access.ts`):

- `requireActor` (in `session.ts`) resolves the session; `route()` calls it for every protected route.
- `requireOwnerAccount` requires the user's current email to be on the allowlist, for trip creation (`POST /api/trips`) and `/trips/new` draft AI chat (`/api/ai/chat/draft`). `requireEditorAccount` (the `route()` option `editorAccount`) admits the allowlist or anyone with an accepted editor or owner grant on some trip, for place search and place lookup; viewers and strangers never reach them.
- `tripAccess` returns `{ role, primaryOwner }`: `owner` with `primaryOwner` for the trip's creator while still allowlisted, otherwise the highest role among the `accepted` grants whose `viewer_user_id` is the current user (a grant of any role needs no allowlist entry), otherwise nothing. Email alone never grants access after acceptance, and an email change does not break a grant for the same linked account.
- `requireTripRead` answers 404 when access is missing, so trip IDs cannot be probed. `requireTripEditor` (events, bookings, notes) answers 404 for an unreadable trip and 403 for a viewer. `requireTripOwner` (the trip itself and sharing) answers 404 for an unreadable trip and 403 for an editor or viewer. Every trip mutation and share action uses one of them.
- **Address matching** (`emailKey`, `src/shared/email.ts`) decides whether two addresses are one person for the owner allowlist, the sign-in gate, invitation acceptance and duplicate invitations. Gmail ignores dots and everything after the first `+`, and googlemail.com is the same mailbox as gmail.com, so those collapse to one key; every other domain is compared as typed, because other providers treat dots and `+` differently. It is safe for Gmail because Google never issues two accounts that differ only by dots and does not allow `+` in an address. A malformed address, or one whose name is empty after stripping, keeps its typed form so it cannot collide. The gate compares keys in application code against pending Gmail-domain invitations, an invitation lookup for a trip loads that trip's entries, and one person never has two entries on a trip; no column or migration is involved.
- Removing an email from `TRIP_OWNER_EMAILS` blocks the trips that identity created on the next request; trips where they hold an editor or owner grant are unaffected. Update the allowlist before an owner changes Google email. Making someone an owner of a trip is done in the Share dialog and needs no allowlist entry; the allowlist only decides who creates trips.

#### Roles

| Capability | Viewer | Editor | Owner |
|---|---|---|---|
| Read the trip, its map and bookings | yes | yes | yes |
| Add, edit, duplicate, delete and restore events; change bookings, book-by dates, prices and notes | | yes | yes |
| Use the AI Planner for item changes and item proposals | | yes | yes |
| Use place search and place lookup | | yes | yes |
| Edit trip details (directly or via AI proposals), time zone, budget and globe point; delete the trip | | | yes |
| See who the trip is shared with; invite, change roles, revoke | | | yes |
| Create trips (`/trips/new` and draft AI chat) | allowlist only, whatever the trip role | | |

The creator is always an owner while allowlisted and is never a grant row, so no one can remove or demote them. A trip always keeps an owner: demoting or revoking the last accepted owner is refused with 409 `last_owner` unless the creator is still an owner (their account exists and they are allowlisted). Once the creator's account is deleted, `owner_user_id` is null and the trip depends on its owner grants alone. Several accepted grants for one account (under different invited addresses) resolve to the highest role. An owner may change their own role, which lets a co-owner step down. A role change takes effect on the person's next request, as revocation does. Concurrent editing needs nothing new: every item and trip write carries `expectedVersion` (or `baseVersion` on proposals), so two editors cannot overwrite each other; the loser gets a 409 and reloads. `shared/roles.ts` holds `canEdit`, `canManage` and the labels the screens use.

PostgreSQL applies no row-level policies, and the runtime credential can read every trip row. The DAL is therefore the only per-trip authorization boundary, and a missed check is a data leak. Keep checks in the central helpers and treat owner, editor, viewer and anonymous regression tests as release-blocking. Route handlers and server functions are public entry points; navigation, client guards and layout redirects are not protection.

#### In-App AI Planner security

- **Authorization & Origin:** Every AI chat and proposal endpoint requires a valid session, same-origin `Origin`, and `requireTripEditor` (or `requireOwnerAccount` for `/api/ai/chat/draft` and `requireTripOwner` for proposals containing `set_trip_details`). Viewers receive `403`.
- **Server-enforced invariants:** Tool outputs are untrusted and pass through `itemInputSchema`, `scheduleErrors`, and `applyAiPatch`. The model cannot mark items `Booked`, alter a user-`Booked` item's booking state, set `quote` prices, supply map coordinates/URLs, manage sharing/roles, or delete a trip or account.
- **Rate limits & timeouts:** Per-user in-memory rate limits (`src/server/core/rate-limit.ts`), 60 s upstream timeouts (`AbortSignal.timeout`), and max 6 tool steps per turn bound runaway usage.
- **Logging & caching:** All chat/proposal endpoints return `Cache-Control: private, no-store`; prompts, chat messages, tool arguments, and upstream credentials (`AI_API_KEY`) are never logged.
- **Gmail booking sync security (`GMAIL-1`–`GMAIL-5`):** Token encryption uses AES-256-GCM with an HKDF-SHA256 key (`TOKEN_ENCRYPTION_KEY` or `AUTH_SECRET`, salt `field-notes-gmail-v1`, info `token-encryption`) in `src/server/modules/gmail/crypto.ts`. OAuth CSRF and account binding verify an HMAC-SHA256 `HttpOnly` cookie (`gmail_oauth_state`) tying `{ nonce, userId, returnTo, exp }` before storing tokens. Token refresh failures returning `invalid_grant` or `401` mark `status = 'expired'` and wipe `access_token_enc`. Before returning email text (`readGmailMessage`), `scrub.ts` extracts plain text (stripping HTML, ignoring attachments), redacts Luhn-valid 13–19 digit card numbers, US SSNs, and explicit passport numbers while preserving booking confirmation codes, and caps output at 8,000 characters. Tokens, email addresses, and email bodies are never logged.

### Deployment exposure

The default is a public HTTPS sign-in shell. No unauthenticated page, metadata, static generation, shared cache or crawler receives trip data: personalized pages and APIs send `Cache-Control: private, no-store`, and `generateStaticParams` and public metadata are not used for user data. `TRIP_OWNER_EMAILS` is normalized on every read and must list at least one owner in production (reading it empty there throws); there is no self-service owner registration. If "do not expose the webpage" means no internet-reachable route at all, put the whole app behind a VPN or private ingress; viewers must then join that network, and Google sign-in still applies (see [Open questions](#open-questions)).

#### Working without internet (`TRIP-13`)

HTTP responses stay `private, no-store`, so no shared proxy or CDN stores trip data. What the device keeps is private to the browser of the signed-in person. Behaviour is specified in [Live day v1](live-day-v1.md#without-internet-trip-13).

- **Connection (`src/lib/connection.ts`):** the only reader of `navigator.onLine`, which says a network exists but not that it works. Any answer from the server means online; a request that fails or gives no full answer in time (8 s for a save, 5 s for a check) means offline. `connection.request` reads the whole body inside the limit. While offline, one poller keeps asking: the revision check on pages that have one, else `/api/health`.
- **Queue (`src/lib/outbox.ts`, `outbox-store.ts`, `outbox-client.ts`):** every change that works offline goes through it, online or not. Entries live in IndexedDB (`fn-outbox`) and are sent in order by one tab, held by a Web Lock. Without IndexedDB or Web Locks they are kept in memory for that tab, and the page says to keep it open. A `5xx` answer lets unrelated changes pass and is shown after five failures.
- **What the page shows:** server data with the waiting entries applied (`outbox-view.ts`). An entry is forgotten when every copy of the trip on the device is newer than the time the server saved it (`x-saved-at` against `x-server-time`, both on the server's clock).
- **Sending twice is safe:** new events, ideas and expenses carry an id made on the device, remembered in `device_ids` (migration `0025`), so a repeat returns the existing row. `POST …/items/replan` compares values rather than versions: it applies while the start and outcome the person saw still hold, counts as done if the event already has what was asked, and otherwise answers `409 field_conflict` with the event ids. Queued writes send `x-queued-by`; `route()` answers `401` if someone else is signed in by then.
- **Service worker (`public/sw.js`, production builds only):** `fn-static-v2` holds build files (cache-first), `fn-private-v2` the pages, covers and save lists, `fn-tiles-v2` map tiles. A navigation to `/` or a trip gets the network's page, or after 3 s without one the saved copy while the request finishes behind it. An older answer never replaces a newer copy. Next's page data (`RSC`) is not intercepted: `experimental.useOffline` keeps a failed refresh waiting instead of loading the page again, which would lose typed text. `src/lib/offline/saved-navigation.ts` opens a saved page as a whole page when a link gets no answer.
- **Saving ahead (`src/lib/offline/save.ts`, `GET /api/offline`):** trips under way or starting within 14 days, and any trip that is opened: the page, the build files it loads later, the cover, and the tiles around its stops at zoom 10 to 14 (at most 400 a trip, read through a MapLibre protocol in `map-protocol.ts`).
- **Purge:** signing out, deleting the account, a sign-in page that is really shown, a `401`, or a different person signing in (`DeviceSync`) removes pages and tiles; signing out and a different person also remove the queue. An expired session keeps the queue for the same person. A `403`, `404` or `410` for a trip removes that trip's copy.

### Input and browser security

- Validate with the shared zod schemas in the browser for feedback and again on the server for trust. Validate IDs as UUIDs, bound every size, and never build SQL from user-supplied field names.
- Render user and AI text with React escaping only; never inject HTML. Reject unsupported URL schemes. External links use `rel="noopener noreferrer"`.
- Same-origin requests only, with the `Origin` check on every mutation. No permissive CORS.
- Invitation tokens are random, short-lived, hashed at rest, carried in the fragment and never logged; see [Sharing and invitations](#sharing-and-invitations).
- The trip cover is the only file upload. The server checks its JPEG structure and strips its metadata ([Trip cover](#trip-cover)), stores it in the database and serves it from the app's own origin as `image/jpeg` with `nosniff`. The app never fetches an image from anywhere else.
- Headers (set in `src/proxy.ts`): HTTPS and HSTS in production; a global `Referrer-Policy: no-referrer`; frame denial; MIME-sniffing protection; a restrictive CSP compatible with the sign-in redirects (Google, and Apple and WeChat when set up), with self-hosted fonts, no third-party font, style or script origin, and `frame-src https://www.google.com` only (for the Maps Embed API). Final CSP origins are set at deployment. Embedded Google frames set `referrerpolicy="origin"` so the key's site restriction works.

### Container deployment

`docker compose up -d` is the supported way to self-host. One image holds the web server and the migration command, built in three stages: dependencies (`npm ci --ignore-scripts`), a build stage that runs `next build` with `BUILD_STANDALONE=1` and bundles `scripts/migrate.ts` into one file (`migrate.mjs`, with a `require` shim because `pg` is CommonJS), and a small runtime stage that holds only Next's standalone output, its static files and `migrate.mjs`. It runs as the unprivileged `node` user, needs no secrets at build time and is about 360 MB.

`docker-compose.yml` defines four services:

| Service | Role |
|---|---|
| `db` | `postgres:17-alpine` on a named volume. It publishes no host port, and its health check gates the others. |
| `migrate` | A one-shot run of `node migrate.mjs` on every `up`, so an update migrates itself before the app starts. A failed migration stops the app from starting and shows in `docker compose logs migrate`. |
| `app` | The web server, started only after `migrate` succeeds. It listens on `127.0.0.1:${APP_PORT:-3000}` only, drops all Linux capabilities and sets `no-new-privileges`. Its `HEALTHCHECK` calls `/api/health`. |
| `caddy` | Optional (`--profile https`): `caddy:2-alpine` obtains and renews a certificate for `APP_DOMAIN` and proxies to `app:3000`. It refuses to start with a clear message when `APP_DOMAIN` is empty. |

Required settings (`APP_ORIGIN`, `AUTH_SECRET`, the Google client, `TRIP_OWNER_EMAILS`, `POSTGRES_PASSWORD`) fail `docker compose` with a named message when missing; the optional keys default to empty. The compose file builds `DATABASE_URL` from `POSTGRES_PASSWORD`, so the password should be hex or base64 without URL-reserved characters (`openssl rand -hex 24`). Without the `https` profile the app speaks plain HTTP on localhost, so a public deployment needs the profile or your own HTTPS proxy: Google sign-in and the secure-cookie settings assume an `https` origin. Backups and restore use `pg_dump` and `psql` through the `db` container (see the README).

### Secrets and configuration

Server-only variables: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, optional `TOKEN_ENCRYPTION_KEY` (dedicated AES-256-GCM Gmail token encryption secret; falls back to `AUTH_SECRET` via HKDF-SHA256), `DATABASE_URL`, `MIGRATION_DATABASE_URL` (optional, schema-owner, migrations only), `TRIP_OWNER_EMAILS`, `APP_ORIGIN`, optional `AUTH_URL`, optional `AUTH_WECHAT_ID` and `AUTH_WECHAT_SECRET` (both are needed for WeChat sign-in) with `AUTH_WECHAT_PLATFORM`, optional `AUTH_APPLE_ID` (the Services ID), `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID` and `AUTH_APPLE_PRIVATE_KEY` (the `.p8` signing key; all four are needed for Apple sign-in, and the key is a secret), optional `GEOAPIFY_API_KEY`, optional `ROUTING_BASE_URL` (custom OSRM base URL when `GEOAPIFY_API_KEY` is unset, or `"off"` to disable fallback street routing; when unset, uses public `routing.openstreetmap.de/routed-car` with `router.project-osrm.org` fallback for `drive` and `routing.openstreetmap.de/routed-foot` for `walk` under 1 req/s pacing), optional `FX_RATES_URL` (custom reference exchange-rate base URL, or `"off"` to disable external FX lookups; when unset, queries `api.frankfurter.dev/v1/latest` with `open.er-api.com/v6/latest` fallback under 1 req/s pacing), optional `SMTP_URL` with `MAIL_FROM`, optional `REMINDER_CRON_SECRET` (Bearer token protecting `POST /api/internal/reminders/run` for scheduled booking reminders, `BOOK-6`), and optional `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (default `"gpt-5.4"`), and `AI_API_MODE` (`"responses"` default, or `"chat"`). `WECHAT_OPEN_ORIGIN` and `WECHAT_API_ORIGIN` exist only to point a test at a stand-in for WeChat's hosts, `APPLE_ORIGIN` for Apple's, and `GMAIL_OAUTH_AUTH_URL`, `GMAIL_OAUTH_TOKEN_URL`, `GMAIL_OAUTH_REVOKE_URL`, `GMAIL_API_BASE_URL` for Gmail OAuth/API integration tests. Leaving `AI_BASE_URL` blank disables the in-app AI planner cleanly (CHAT-7). `SMTP_URL` (for example `smtps://user:password@smtp.example.com:465`) holds the mail password, so it stays on the server and out of logs; invitation email is on only when both are set, and `MAIL_FROM` should be an address the mail service allows (for example `Field Notes <notes@example.com>`) on a domain with SPF and DKIM, or invitations land in spam. The lookup key stays on the server; only the bounded location query goes to Geoapify. `GOOGLE_MAPS_EMBED_API_KEY` is optional and is a browser key (it appears in the embed address); restrict it in Google Cloud to the Maps Embed API and the site's address. The server passes it to the trip page. No secret uses a `NEXT_PUBLIC_` prefix. Use separate development and production OAuth credentials and callback URIs, and rotate anything exposed.

Over a network the database connection uses TLS. In the container setup the database sits on a private Compose network, publishes no host port and is reachable only by the app and migration containers, so it does not use TLS. The runtime role has CRUD on app tables and cannot alter the schema; no superuser or service-role key is in app code. No Supabase Data API key reaches the browser; if the provider's Data API is enabled it must have no permissive anon policy, or it should be disabled. Choose the Supabase pooler that fits the app host and check driver compatibility before deployment ([connection options](https://supabase.com/docs/guides/database/connecting-to-postgres), [pooling guidance](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits)).

### Privacy and logging

- There is no public trip list, search, guest access or public share URL; an invitation link only starts identity verification.
- Sign-in keeps only Google's subject, verified email, name and optional avatar, from Apple only its subject, the name it sends once and, unless hidden, the verified email, and from WeChat only the nickname and the `unionid` or `openid`. No location tracking, contacts, passport, payment card, reservation code or booking confirmation is collected. A trip cover is stored without its metadata (no location, camera or time).
- Tokens have 256 bits of randomness; invitation actions need an authenticated owner. No separate rate-limit service is used; the 60-second resend limit is a safeguard for the emailed link, not abuse protection.
- An invitation email goes only to the address the owner typed and holds only the trip title, the sender's name, what the role allows and the link; the host's mail service and the recipient's mail provider can read it, which is why the Share dialog still states what an invitation reveals (ACCESS-8).
- Never log request bodies, cover images, pasted responses, normalized drafts, trip titles, destinations, notes, place names, map links, coordinates, prices, emails, invitation tokens or URLs, OAuth codes or tokens, or session IDs. Mail failures log the error's class and code only, because a mail error's message holds the address and the server's reply. Unexpected route errors log only the error class, a database error's SQLSTATE code and constraint name, and a generated request ID, because database and provider messages can contain submitted values.
- No analytics SDK. Pilot measurement uses aggregate counts that cannot reconstruct a trip (see [Pilot counts](#pilot-counts)).
- Deletion removes live data at once; backup retention depends on how backups are taken and must be disclosed to anyone you share a trip with.

## 7. Reliability, performance and observability

### Failure behavior

| Failure | Expected behavior |
|---|---|
| Google OAuth unavailable or callback fails | Sign-in retry; no private content without a valid session. Existing database sessions work until expiry. |
| Apple or WeChat unavailable, or Apple's key unusable | That button fails or is hidden (the server log says why for the key); Google keeps working. |
| AI provider unavailable or unconfigured | Manual creation and editing remain fully usable; chat panel shows an unconfigured notice or error banner with **Retry** / **Stop generating**. |
| Database unreachable | Safe retryable error, never an empty dashboard that looks like deleted data; no stale shared cache. Forms keep their values. |
| Save fails or conflicts | Nothing is marked saved before commit. The form keeps its values and offers retry; on `409` it says the event changed elsewhere and keeps the edits, and the page behind it already shows the change (TRIP-11). |
| Maps Embed API unavailable or unconfigured | The event panel shows the event without a map; the Road route switch is hidden. |
| Geoapify unavailable or unconfigured | The event editor keeps manual place and map-link fields usable (without a key it hides **Find place on map**). Automatic pins are skipped without a message; events stay unpinned until a later place change or a manual pin. |
| Globe asset fails | Only the globe is affected; the list and filters work. |
| Unsafe URL or notes | Unsafe schemes rejected; text rendered escaped. |

AI chat timeouts/retries, invitation races, lost redirects and lost links are covered in [In-App AI Planner](#in-app-ai-planner) and [Sharing and invitations](#sharing-and-invitations). Google OAuth and the database are required runtime dependencies (Apple and WeChat sign-in are optional, and an outage of either leaves Google working); the AI provider (`AI_BASE_URL`), Geoapify lookup and the SMTP server are optional (without AI, manual planning works normally; without email, owners copy the link). There is no weather or flight-status dependency.

### Performance

No scale infrastructure for the personal dataset: no Redis, search engine, background workers or event sourcing. Live updates cost each visible page one small authenticated read every 3 seconds (session, access check and the trip's version, or the visible trips for the dashboard) and a refresh only when something changed. A trip cover on a card or in the header is the small copy (tens of kilobytes); the full one loads only in the full-size view. The dashboard is one bounded query and a trip's items one query; status and totals are computed over those small results. If counts grow, add cursor pagination based on measured latency without changing the API. Use a Node runtime and a small bounded `pg` pool. On a serverless host, use the provider's transaction pooler and disable unsupported prepared statements if needed ([Supabase pooling guidance](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits)). A short smoke test confirms one dashboard and one trip page stay responsive with a realistic dataset; there is no load-testing setup.

### Observability

- Built: an unexpected route error logs one line, `[requestId] ErrorName SQLSTATE constraint` (`errorTag` in `src/server/core/http/respond.ts`; the last two only for database errors), and a failed pilot count logs `[usage]` with the same tag. Nothing else is logged, under the never-log rules in [Privacy and logging](#privacy-and-logging).
- Before launch (not built): structured request logs (route, status, duration, sanitized error code) under the same rules.
- `docker compose ps` and `docker compose logs` (or the host's and database provider's own health, connection and backup views) are enough for the MVP; no paid APM.
- Built: `GET /api/health` reports only healthy or unhealthy after a short database check, with no credentials, SQL, provider detail or user state; a failed check logs only its error class. The container's `HEALTHCHECK` uses it.

### Pilot counts

Daily totals in `usage_counts` support the pilot in the PRD's "Validation and MVP acceptance". Names are a fixed list in `src/server/modules/usage/usage.rules.ts`:

| Name | Counted when |
|---|---|
| `ai_trip_created` | A trip is created with AI planner items. |
| `ai_item_created` | An AI-drafted item is added to a trip (direct apply, applied proposal, or initial items on trip creation). |
| `ai_item_edited` | A person saves a change to a `source = ai` item that isn't a copy: a full edit, a value or section saved in place, or a notes save. Saving in place counts each value or section, so this counts saves, not editing sessions. A save that leaves the stored item as it was (a title re-trimmed; `contentChanged` compares the rows before and after, provenance included, bookkeeping columns not) counts nothing. |
| `ai_item_first_edited` | The first of those saves for each item, recorded in `person_edited_at` in the same transaction as the change, so each AI item counts once however many saves follow. |
| `ai_item_deleted` | A `source = ai` item that isn't a copy is deleted. |
| `manual_trip_created`, `manual_item_created` | Manual creation. |
| `due_date_set` | A book-by date is new or changed. |
| `item_booked` | An item changes to **Booked**. |

Booking-list actions count only `due_date_set` and `item_booked`, never `ai_item_edited` or `ai_item_first_edited`. The AI planner's own edits and deletions count none of the person-edit names above, so the AI item counts keep measuring people, and a person's copies of AI items count in none of them, so all three describe the same items as `ai_item_created`.

`countUsage` (`usage.service.ts`) runs after the action succeeds, outside its transaction. It upserts `count = count + n` and swallows errors, logging only the error tag, so a missing table or failed count never fails the owner's request. `npm run pilot:report` (`scripts/pilot-report.ts`) reads the table with `DATABASE_URL` and prints totals, figures per ISO week (Monday start) and two rates: AI items people changed (`ai_item_first_edited` out of `ai_item_created`), and saves per changed AI item (`ai_item_edited` out of `ai_item_first_edited`), which depends on how finely the app saves, so compare it only across the same version. It has no web route.

## 8. Development and testing

### Local database

`embedded-postgres` (PostgreSQL 17) runs locally and per test run in Vitest global setup. The test database's global setup removes embedded-postgres's exit hooks (`async-exit-hook`) once it has stopped the server, because they ended the process with status 0 and hid failing database tests from the exit status of `npm test`. `npm run dev` (`scripts/dev.ts`) starts it when `DATABASE_URL` points at `localhost` on `DEV_DB_PORT` and nothing is listening there, applies pending migrations, runs `next dev`, and stops the database it started when the app exits; a database already running is used as is. `npm run db:start` and `npm run dev:app` run each half alone. Deployment keeps the separate `db:migrate` step (see [Migrations](#migrations)).

### Seed data

`npm run db:seed:hawaii` (`scripts/seed-hawaii.ts`, data in `scripts/demo-trips.ts`) seeds a detailed Hawaii trip, a past trip shared with the owner by a made-up user (`sam.rivera@example.com`, created without an OAuth account), an empty trip and a short trip happening now, with dates relative to today in Hawaii. Items go through `itemInputSchema`, `scheduleErrors` and `toValues` just like live writes, so seed data is always writable by the app; it writes no usage counts. A re-run deletes only the owner's trips with the test titles and the made-up user's trips. It runs with `tsx --conditions=react-server` so `server-only` modules load, and refuses `NODE_ENV=production`. Soft-deleted events are not seeded, because **Recently deleted** lists only deletions made during the visit. A feature that adds a trip-page state adds it here and to `tests/db/demo-seed.test.ts`.

### Test strategy

Vitest runs `unit` and `db` projects (`npm run test:unit`, `npm run test:db`, or `npm test`). Route-handler tests call the real handlers with only the session lookup mocked. Browser checks run against a standalone build.

**Unit** (`tests/unit`):

- Map links: each coordinate pattern, percent-encoding, bad and out-of-range values, shortened links, non-https and user-info rejection, tracking parameters, pasted coordinates, provider-label spoofing (`google.com.evil.example/maps`, `evil.example/google.com/maps`, `user@maps.google.com`), Amap/Baidu never pinned, the eight-waypoint hand-off cap.
- Day map: projection (single stop, identical stops, high latitude, antimeridian), clustering, label collision, scale bar, haversine, road-route segments.
- Map framing (`map-framing.test.ts`): a flight home and a far stop left out, two real destinations and a nearby day trip kept, a flight arrival near the day's stops framed, flights alone framed, the antimeridian, the projection's scale; the 8 km minimum, widening for a near town, the 40 km limit, one place alone, close stops kept apart; label ranks by scale; edge pointer placement, merging and directions.
- Route geometry & street routing (`route-geometry.test.ts`, `routing-service.test.ts`): spherical slerp `greatCircleArc`, antimeridian `MultiLineString` splitting (`greatCircleSegments`), `curvedGroundFallback`, `roundRouteCoord`, `isGroundLegRoutable`, `routeLegsPostSchema` bounds, Geoapify and OSRM/OSM car & foot response parsing, 24h positive / 30s negative LRU caching, `1 req/s` public upstream pacing, `< 0.03 km` / `> 250 km` short-circuiting, `ROUTING_BASE_URL=off`, and graceful non-throwing fallback on upstream errors/timeouts.
- Place lookup: qualified and multi-destination queries, bounded fallbacks, wrong-region/name rejection, ambiguous venues, stale responses, whitespace normalization and preservation of reviewed choices.
- AI item safety (`items-ai.test.ts`): `aiItemPatchSchema` and `applyAiPatch` refuse `Booked`, refuse modifying a user-`Booked` item's booking state, refuse changing to/from flight, refuse flight fields on non-flight items and vice versa, clear map pins on location change, mark new/changed prices as `"estimate"` while preserving unchanged quotes, and reject empty patches.
- Time and booking: placement, order, flight consistency, DST gaps and overlaps, zone changes, status boundaries, due state across DST and zone changes.
- Money: exact decimals (`0.1 + 0.2` stays exact), grouping, same-currency comparison, unverified counts, display.
- DTOs never expose token hashes, OAuth values or fields a viewer may not see.
- Site icons (`app-icons.test.ts`): each file in `src/app` is the PNG or ICO it claims to be and under 8 KiB.
- AI config (`ai-config.test.ts`): blank `AI_BASE_URL` returns `null`, default model `gpt-5.4` and `responses` mode, trailing-slash trimming, explicit `AI_API_KEY` / `AI_MODEL` / `AI_API_MODE=chat`, and safe `null` fallback + non-secret error log on malformed URLs or invalid `AI_API_MODE`.
- Field-level saves (`fields.test.ts`): merging changed fields when each still holds its starting value, a conflict on a field changed elsewhere (nothing merged), no clash over another field, a flight's schedule swapped for an event's and back, key order ignored, and the patch schemas (known fields only, at least one change, a starting value for each).
- Trip cover (`cover-jpeg.test.ts`, `cover-image.test.ts`): the segments kept and dropped (EXIF, XMP, ICC, IPTC, comments, the JFIF thumbnail, a JFIF extension thumbnail, data after the end marker), progressive scans with tables between them, the size read from the frame, and refusals (not a JPEG, cut short, no frame or scan, two frames, lossless or arithmetic coding, 12-bit samples, zero height); the browser's size and shape rules and its quality steps.
- Live updates (`live-revision.test.ts`, `live-changes.test.ts`): the watcher on a fake clock (waits for the rendered revision, the 3 s pace, nothing while hidden, focus asks at once, one refresh per revision with no loop, backoff to 30 s, stopping after 401, 403 or 404, no check while this tab saves, dispose); added, changed, pinned and removed events and each note.
- Themes (`theme.test.ts`, `theme-save.test.ts`, `theme-fonts.test.ts`, `toast-queue.test.ts`, `globe-layout.test.ts`): supported theme names, fallback to Instrument, `PATCH /api/account/theme` schema validation, per-tab serialized/coalesced save queue and failure-retry semantics, font-preload 400 ms timeout race, quiet-action vs Undo/note toast ordering and `after-theme` / `after-header` placement, and globe initial-view centring, per-theme marker appearance, circle-edge label clamping and keep-out avoidance.

**PostgreSQL integration** (`tests/db`):

- AI item mutations (`items-ai.test.ts`): `updateItemByAi` and `deleteItemByAi` allow owners and editors, refuse viewers (403) and strangers (404), enforce the `Booked` guard in DB, clear pins on location change, soft-delete with 10-minute restore, and bump trip version.
- The 250-item cap under concurrent create and duplicate; shared limits for manual and AI-drafted data.
- Trip and account cascades; soft delete, restore, purge and `restore_time_invalid`; duplicate rules; version conflicts; check constraints.
- Field-level saves (`field-saves.test.ts`): an event field saved over an AI change to another field, a refused clash naming the field, the book-by and DST rules through the new path, the confirmation before an event becomes a flight, FLIGHT-2 for Booked, an AI price kept unverified until changed and the pilot count per save, the route's roles, Origin and no-store; a trip field saved after an event edit moved the trip version, a clash, a reversed date range, the globe point set and cleared, the time-zone confirmation, and owners only.
- Booking-list actions: Booked clears the date, Undo, FLIGHT-2 refusal, version and Origin checks, owner-only access and pilot counts.
- Owner, co-owner, editor, viewer, unrelated-account and anonymous access across items, trip settings, sharing, place helpers, and account deletion (`member-roles.test.ts`); role changes and revocation on the next request; a revoked viewer can still sign in and delete their account.
- Account deletion (`account-deletion.test.ts`): a co-owner keeps the trip; `keep` is refused rather than deleted once the other owner has left; concurrent requests (a trip created for, a handover to, or a second co-owner leaving with an account being deleted) never strand a trip, with the competing request held while the deletion waits; a trip nobody else owns needs a decision (409, nothing changed) and honors `transfer` and `delete`; the order ownership passes in; trips shared with no one are deleted; stale, foreign and duplicate decisions are rejected; a non-creator who is the last owner is asked too; the last owner cannot be demoted or revoked while a creator who cannot act (not allowlisted) or no creator is all that is left.
- Map camera (`map-camera.test.ts`): the view helpers, the flight path (endpoints, no bad numbers or jumps, zooming out over a long way, longer for farther), where to look for a stop and a day, the focus store, and the director on a fake clock (resting, passing over, retargeting, easing out and staying after any number of visits to the map and never going back to the whole trip, flying far off without zooming out much, holding and releasing, taking over, `glide`, out of sight, reduced motion); and the pointer and focus rules (`map-pointing.test.ts`).
- WeChat sign-in (`wechat-sign-in.test.ts`, `wechat-provider.test.ts`): Auth.js itself runs the whole flow against a stand-in for WeChat's two hosts, so the authorization address (with `#wechat_redirect`), WeChat's GET token call, the profile call, the gate, account creation, reauthentication, connecting to a signed-in account and the refusal of one that belongs to another are all exercised; only WeChat is simulated.
- Apple sign-in (`apple-sign-in.test.ts`, `apple-provider.test.ts`): Auth.js itself runs the whole flow against a stand-in for `appleid.apple.com` (discovery, the token call, an ID token with the nonce), and a browser model that withholds `SameSite=Lax` cookies from a cross-site POST, so the authorization address, the client secret the stand-in verifies (ES256, claims, expiry), the return bounce, the gate, a shared and a hidden address, the one-time name, reauthentication, connecting to a signed-in account, and the refusal of an address that belongs to another account are all exercised; only Apple is simulated. The `form-action` hosts for the sign-in redirects are checked in `proxy-csp.test.ts`.
- Invitations: pending, expired, revoked, wrong email, success, retry, race, staging cookie; raw token never stored; grants survive an email change; an accepted link cannot bind another account. By link (`link-invitations.test.ts`): created, listed, renewed and revoked without an address; admitted by whoever opens it first, with Google or without any email, once; the gate admits a new Google account for an unused link but only with a verified email. Invitation email (`invitation-email.test.ts`, `mail-smtp.test.ts`): sent, failed and off, the resend limit, no address in logs, and a real SMTP sink checking recipient, reply-to, text and HTML parts, escaping and header injection.
- AI chat migration (`migration-ai-chat.test.ts`): `0015_ai_chat` drops the four legacy `oauth_*` tables, creates `trip_chat_messages` and `trip_proposals` with `role`, `status`, and length check constraints, cascades on trip delete, sets null on user or message delete, and cleanly runs `down()` and `up()`.
- Pilot counts and the demo seed.
- Automatic pins (`auto-pin.test.ts`, `auto-pin-backfill.test.ts`, `place-lookup.test.ts`): island aliases, US state codes, subset-safe landmark matching across non-admin `result_type`s; a clear match becomes an automatic OpenStreetMap pin and bumps the trip; an unclear match, no result, a failure or no key pins nothing; flights, placeless and linked events are skipped and a repeated place is looked up once; an event renamed, given a link or deleted during the lookup is left alone; lookups are spaced 250 ms apart; which person and AI actions ask for one (a notes-only save doesn't); a new place drops an automatic pin but not a saved link, and a saved link replaces an automatic pin; `POST /api/trips/[tripId]/auto-pin` role/Origin/rate-limit/no-store/dedup checks; the database check.
- Street routing endpoint, whole-trip overland legs & airport endpoint coords (`routes-api.test.ts`, `map-legs.test.ts`): `POST /api/routes/legs` 401/403/422/`private, no-store`/rate-limit checks, `FlightEndpointDTO.coordinates` populated on mapped flights, and `Whole trip` same-island `interDay` routing with ocean/ferry jump guards.
- Reviewing AI drafts (`item-review.test.ts`): one and many, idempotent, undo, one trip-version bump; all or nothing on a stale version, a manual event, a missing one or another trip's; the route's roles, Origin, list rules and no-store; a reviewed AI flight's airport pin; an AI change undoing a review (and a no-op change not); a person's edit and a copy keeping it; the database check.
- Trip cover (`trip-cover.test.ts`): upload, replacement and removal by an owner and a co-owner, each with one version bump and the summary's addresses; a stale `base` refused with nothing changed; the stored bytes without their metadata; `GET` for every role with `image/jpeg` and no-store, and 404 for strangers and for no cover; editors and viewers refused; the `Origin` rule; 400, 413 and 422 bodies with nothing written; deleting the trip takes the cover; the dashboard's cards; the database checks.
- Live updates (`live-revision.test.ts`): both revision routes match what the page and dashboard were rendered with, for every role, uncached; they move with an added event, an AI change, a role change, a new or shared trip and an ended share; strangers, ended shares and signed-out requests learn nothing.
- User theme (`user-theme.test.ts`): `User.theme` defaults to `instrument`, check constraint rejects invalid values, `PATCH /api/account/theme` saves idempotently across roles with `no-store`, 422 on bad values or extra fields, 403 on bad/missing `Origin`, 401 when signed out, and isolation between accounts.

**Browser checks:** no trip data for anonymous or signed-out requests; refused and removed identities; `Origin` rejection; `/settings` theme switching (including failure toast width at 390 px, 1-Tab **Try again**, and reload persistence) across all three themes; manual create and edit; zone preview, DST choices and conflicts; sharing with a second Google account (wrong account, revoke, lost link); delete, tab close and restore; Undo focus, menu and tab keys, one Back to the dashboard; no third-party request until an event map or road route opens; reduced motion; keyboard, focus, contrast and error associations.

## 9. Edge cases

| Scenario | Behavior | Where |
|---|---|---|
| AI tool returns invalid date, flight field, or `Booked` | Rejected by server validation before DB write/proposal storage; field errors returned to model for self-correction | [In-App AI Planner](#in-app-ai-planner) |
| Manual edit races with a pending AI proposal | `baseVersion` check returns HTTP `200` with `conflicts[]` (auto-dismissing deleted targets); manual edits are never silently overwritten | [In-App AI Planner](#in-app-ai-planner) |
| AI-supplied `Booked`, or a flight marked `Not required` | Rejected | [Booking status and due state](#booking-status-and-due-state) |
| Flight placeholder without details | Allowed as `needs_booking`; under **Undated flights** without a date | [Time zones](#time-zones) |
| Booked flight missing an airport, time or zone | **Booked** disabled; server rejects | [Trip and event forms](#trip-and-event-forms) |
| DST gap or repeated hour | Owner fixes or chooses; nothing shifts | [Time zones](#time-zones) |
| Trip zone or date range changed | Preview first; saved values kept; out-of-range items stay | [Time zones](#time-zones) |
| Owner edits while a viewer has the trip open | Viewer sees changes on reload; there is no live sync | — |
| Viewer guesses a trip ID or calls a write route | 404 or 403; no change | [Authentication and authorization](#authentication-and-authorization) |
| Viewer's Google email changes; revoked viewer wants to delete their account | Access follows the linked subject; account deletion still works | [Authentication and authorization](#authentication-and-authorization) |
| An owner deletes their account while others are on the trip | Another owner keeps it; otherwise they pick a new owner (the next in line is suggested) or delete it; with no one else on it, it is deleted | [Deletion and retention](#deletion-and-retention) |
| The last owner is demoted or revoked | 409 `last_owner`; nothing changes | [Roles](#roles) |
| Wrong Google account on an invitation | 403; stays pending; switch-account path | [Sharing and invitations](#sharing-and-invitations) |
| A new WeChat identity, or an Apple one that hides its email, with no invitation by link | Denied: "not set up"; nothing is created | [Authentication and authorization](#authentication-and-authorization) |
| Apple's callback is a cross-site POST, so the session, staging and callback-URL cookies don't come with it | Carried back once through the app's own page; Auth.js then sees them | [Authentication and authorization](#authentication-and-authorization) |
| An Apple sign-in shares an address that already belongs to a Google-only account | `OAuthAccountNotLinked`: refused; sign in the old way, then connect Apple | [Authentication and authorization](#authentication-and-authorization) |
| Someone connects a method that already belongs to another account | `OAuthAccountNotLinked`: refused, nothing changes | [Authentication and authorization](#authentication-and-authorization) |
| An account with only WeChat, or with Apple and the email hidden | Any role on a trip and invitations by link; no email invitations, no trip creation until Google (or Apple with its address shared) is connected | [Authentication and authorization](#authentication-and-authorization) |
| AI provider unconfigured or unreachable | Manual planning works normally; chat shows not-configured or retryable error | [In-App AI Planner](#in-app-ai-planner) |
| Item deleted, then the tab closed | Deleted on the server; restorable for 10 minutes | [Trip page and day map](#trip-page-and-day-map) |
| Restore too late, cap full, or time now invalid | 410 or 409; item stays deleted | [Endpoint summary](#endpoint-summary) |
| Look-alike host, Amap or Baidu, shortened link, AI-proposed flight placeholder | No pin until automatic lookup finds one clear match, the user selects a lookup result or parseable map link, or the flight is reviewed/booked | [Map links and pins](#map-links-and-pins) |
| Signed-out deep link | Sign-in shell only; redirect after sign-in if authorized | [Sign-in, account, `/settings` and sharing screens](#sign-in-account-settings-and-sharing-screens) |
| Notes save fails, then the owner leaves | **Stay** or **Leave without saving** | [Event view](#event-view) |
| A value is saved in place while someone else changed the same value | 409 `field_conflict`; the draft stays open with the message | [Field-level saves](#field-level-saves) |
| An open panel with unsaved changes, then browser Back | The panel stays, with **Keep editing** or **Discard changes** | [Trip page and day map](#trip-page-and-day-map) |

## 10. Requirements traceability

| PRD requirement(s) | Where designed | Verified by |
|---|---|---|
| ACCESS-1, ACCESS-7, ACCESS-12 | [Authentication and authorization](#authentication-and-authorization), [Deployment exposure](#deployment-exposure) | Sign-in gate, Apple and WeChat sign-in flows, anonymous route and header tests |
| ACCESS-2 to ACCESS-6 | [Sharing and invitations](#sharing-and-invitations) (including invitation email), [Roles](#roles), `trip_viewers` | Invitation, invitation-email and role-matrix integration tests |
| ACCESS-8 to ACCESS-11 | [Sign-in, account, `/settings` and sharing screens](#sign-in-account-settings-and-sharing-screens), [Deletion and retention](#deletion-and-retention) | Browser checks; account-deletion integration tests |
| DASH-1 to DASH-9 | [Dashboard](#dashboard), [Trip cover](#trip-cover), [Time zones](#time-zones), [Field-level saves](#field-level-saves), [Deletion and retention](#deletion-and-retention), `src/shared/recommendations.ts`, `duplicateTripPlaces` / `POST /api/trips/{tripId}/duplicate-places` | Dashboard, cascade, edit, trip field-save, cover, `recommendations.test.ts`, and `collab-and-templates.test.ts`; responsive browser check |
| ATLAS-1 to ATLAS-7 | [Dashboard](#dashboard), `trips` atlas columns, `GlobePoint` + `PinPickerMap` (`ATLAS-4`), [Atlas v1](atlas-v1.md) | Catalog, `globe-motion.test.ts` and `globe-layout.test.ts` tests, browser checks |
| CHAT-1 to CHAT-12 | [In-App AI Planner](#in-app-ai-planner), `trip_chat_messages`, `trip_proposals`, `trip_ai_runs` (`0020_ai_background_runs`), `user_trip_drafts` + `draft_ai_runs` (`0021_draft_ai_runs`), `run-manager.ts`, `draft-run-manager.ts`, `aiConfig()`, `/trips/new`, `DraftResumeCard`, `TripChatDock`, `ProposalOverview` + batch `opIds`, `POST /api/ai/parse-booking-pdf`, `tool_status` SSE | `migration-ai-chat.test.ts`, `ai-background-runs.test.ts`, `draft-ai-runs.test.ts`, `ai-config.test.ts`, `ai-chat-contract.test.ts`, `ai-provider.test.ts`, `ai-stream.test.ts`, `trip-proposals-view.test.ts`, `proposals-batch-ops.test.ts`, `ai-chat.test.ts`, `gmail-ai.test.ts`, `booking-upload-and-triage.test.ts`, `item-review.test.ts`, and E2E Chrome smoke tests |
| GMAIL-1 to GMAIL-8 | `user_gmail_connections` (`0016_gmail_connections`), `src/server/modules/gmail/`, `pdf-text.ts`, `/api/integrations/gmail/*`, `/settings` `GmailSection`, AI Planner Gmail tools, `recordPaid` checkbox & server rules, PDF metadata/text extraction & server-built Gmail deep links | `gmail-crypto-scrub.test.ts`, `gmail-pdf-text.test.ts`, `gmail-oauth.test.ts`, `gmail-ai.test.ts`, `trip-prep.test.ts`, `ai-chat-contract.test.ts`, and 3-theme browser checks on `/settings`, `/trips/new`, and `/trips/[tripId]` |
| PLAN-1 to PLAN-10 | `plan_items`, `trip_day_notes`, `trip-insights.ts`, `quick-add.ts`, [Time zones](#time-zones), [Map links and pins](#map-links-and-pins) | Time, CRUD, insights, `quick-add.test.ts`, and day-note tests |
| PREP-1 to PREP-3, IDEA-1 to IDEA-4 | `trip_checklist_items`, `trip_ideas` (`0018_trip_prep`), `trip_idea_stars` (`0019_idea_stars`), `checklist` & `ideas` modules/routes, AI snapshot & `add_checklist_items`/`add_ideas`/`promote_idea` ops, paste-a-link & `computeDayFreeWindows` | `trip-prep.test.ts`, `trip-prep-unit.test.ts`, `quick-add.test.ts`, `trip-insights.test.ts`, `collab-and-templates.test.ts` |
| FLIGHT-1 to FLIGHT-3 | `plan_items`, [Time zones](#time-zones), [Trip and event forms](#trip-and-event-forms) | Flight and DST tests |
| BOOK-1 to BOOK-8 | [Booking status and due state](#booking-status-and-due-state), `booking_reminder_log`, `/api/account/preferences`, `reminders.service.ts`, `/api/internal/reminders/run`, `scripts/send-reminders.ts`, `POST /api/ai/parse-booking-pdf`, `POST /api/trips/{tripId}/bookings/clear-overdue`, quick-confirm `PATCH .../booking` | Due-state, booking route, reminder sweep, and upload/triage tests (`item-booking.test.ts`, `trip-prep.test.ts`, `trip-prep-unit.test.ts`, `booking-upload-and-triage.test.ts`) |
| BUDGET-1 to BUDGET-11 | [Money](#money), `plan_items` paid columns (`paid_by_user_id`), `trip_expenses` (`0023_trip_expenses`), `trip_exchange_rates` (`0022_trip_fx_rates`), `fx.service.ts`, `ExchangeRatesCard`, `PaidBySummary`, `ExpensesSection`, `convertExactDecimal`, `convertedBudgetComparisonOf`, `paidTotalsOf`, `paidByMemberOf`, `recordedSpendingByYear` | Money, FX, expenses, and attribution tests (`money.test.ts`, `fx-money.test.ts`, `fx-service.test.ts`, `paid-by-member.test.ts`, `exchange-rates.test.ts`, `trip-expenses.test.ts`, `trip-prep.test.ts`, `trip-prep-unit.test.ts`) |
| TRIP-1 to TRIP-15 | [Trip page and day map](#trip-page-and-day-map), [Event view](#event-view), [Field-level saves](#field-level-saves), `quick-add.ts`, `ics.ts`, working without internet, the live day | Browser checks, notes and field-save route tests, live-update watcher and revision route tests, `quick-add.test.ts` |
| MAP-1 to MAP-9 | [Map links and pins](#map-links-and-pins), [Day map](#day-map), [Event view](#event-view) | Map-link, place-lookup, day-map and road-run tests |
| THEME-1 to THEME-3 | [User theme](#user-theme), [Themes v1](themes-v1.md), `/settings` | Theme unit and database/route integration tests, 3-theme browser checks |
| Security, privacy and reliability | Security and privacy; [Failure behavior](#failure-behavior) | Integration and failure tests |
| Out-of-scope items | [Purpose and scope](#purpose-and-scope) | Scope review before PRs |

## 11. Open questions and risks

### Open questions

1. Does "not expose the full webpage directly on the internet" mean private trip data only, or no internet-reachable route? The default is the allowlisted public sign-in shell; choose VPN or private ingress for the latter.
2. What backup schedule and retention will you keep (the README shows `pg_dump`), and will you tell people you share trips with? Deleted trips stay in any backup until it is deleted.

Before launch: production OAuth credentials and callback URLs, a public HTTPS address (the `https` profile or your own proxy), final CSP origins, the no-store check, a privacy and backup note, and a production smoke test.

### Risks

- A missed authorization check exposes private itineraries. The central DAL helpers and owner/viewer regression tests are release-critical.
- Upstream AI provider latency or malformed tool calls: bounded by 60 s request timeouts, SSE streaming with **Stop generating**, server-side schema/domain validation before every write or proposal, and graceful off-state when `AI_BASE_URL` is blank.
- Geocoder coverage and labels vary. Conservative name/region rules and explicit user review reduce wrong pins but can leave a valid place unpinned.
- Time-zone and DST mistakes misplace items; conversion is centralized and tested.
- A public sign-in shell is reachable even though data is protected; VPN ingress costs viewers convenience.
- The allowlist needs a configuration change when an owner's identity changes or a second owner is added.
- Backups can delay physical erasure; decide how long you keep them and say so.
- Text written by other trip members enters the AI trip snapshot; server-side role checks, proposal confirmation for structural/destructive changes, and never allowing `Booked` / share / delete-trip mutations bound the blast radius.
- Auth.js (a beta release), Next.js and the host may change APIs; keep versions pinned, update deliberately and keep OAuth and database smoke tests.

## 12. References

- [Next.js authentication guide](https://nextjs.org/docs/app/guides/authentication): securing Route Handlers and Server Functions.
- [Auth.js provider reference](https://authjs.dev/reference/core/providers): provider configuration, account callbacks and account-linking behavior.
- [Auth.js Kysely adapter](https://authjs.dev/getting-started/adapters/kysely): the required Auth.js table shape.
- [Supabase PostgreSQL overview](https://supabase.com/docs/guides/database/overview): managed PostgreSQL, backups and recovery.
- [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres) and [pooling and limits](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits): choosing a connection mode for the app host.
- [Natural Earth populated places](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) and [terms](https://www.naturalearthdata.com/about/terms-of-use/): place catalog and city labels.
- [OurAirports data](https://ourairports.com/data/): the bundled airport list.
- [d3-geo](https://github.com/d3/d3-geo) and [world-atlas](https://github.com/topojson/world-atlas): globe and day-map projection and geometry.
