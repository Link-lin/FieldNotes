# Travel Planner — Agent Guide

## Repository status

The core app, three per-account themes (`Paper`, `Instrument`, `Archipelago`), `/settings` page, sharing with roles (`viewer`, `editor`, `owner`), trip covers, live updates, migrations `0015_ai_chat`, `0016_gmail_connections`, `0017_trip_day_notes`, `0018_trip_prep`, `0019_idea_stars`, `0020_ai_background_runs`, `0021_draft_ai_runs`, `0022_trip_fx_rates`, and `0023_trip_expenses`, the full in-app AI planner (`CHAT-1`–`CHAT-12`: `src/server/modules/ai/`, detached background `run-core.ts`, `run-manager.ts`, & `draft-run-manager.ts` with reconnectable `/chat/stream` + explicit `/cancel`, persisted `/trips/new` split workspace + dashboard `DraftResumeCard`, expandable trip-page AI chat dock, on-trip proposals with grouped `ProposalOverview` drawer & batch `opIds` apply/dismiss, live `tool_status` SSE progress pills, and in-memory booking PDF/text attachment `POST /api/ai/parse-booking-pdf` + `uploadEvidence`), opt-in read-only Gmail booking sync (`GMAIL-1`–`GMAIL-8`: `src/server/modules/gmail/` including pure-TS/`node:zlib` in-memory PDF text extraction, `/settings` Gmail card, AI Planner Gmail tools, verified email proposals with opt-in **Also record as paid**, and server-built Gmail/PDF deep links), Milestone 2 On-the-Road Essentials (`PLAN-6`–`PLAN-8`, `TRIP-12`–`TRIP-13`), Milestone 3 Trip Prep, Ideas, Reminders & Paid Spend (`PREP-1`–`PREP-3`, `IDEA-1`–`IDEA-2`, `BOOK-5`–`BOOK-6`, `BUDGET-8`–`BUDGET-9`), Milestone 4 MapLibre VectorDayMap + zero-latency `TripPage`, Milestone 5 Rapid Planning, Today Mode & `⌘K` Command Palette (`PLAN-9`–`PLAN-10`, `IDEA-3`, `TRIP-14`–`TRIP-15`), Milestone 6 Collaborative Idea Starring & Clean Trip Templates (`IDEA-4`, `DASH-9`, `src/shared/recommendations.ts`), Milestone 7 Maps, Server-Cached Street Routing (`POST /api/routes/legs`), `PathStrip`, `VectorEventMap`, `PinPickerMap` & Quick Wins, Milestone 9 Per-Trip Display FX Rates & Grouped Proposal Overview (`BUDGET-10`, `CHAT-11`), Milestone 11 Atlas Point Picker, Stay Anchors & Whole-Trip Flight Arcs, Milestone 12 Booking PDF/Text Upload & Fast `Bookings` Triage (`BOOK-7`–`BOOK-8`, `CHAT-12`), Milestone 13 Standalone Trip Expenses & `"Paid by"` Attribution (`BUDGET-11`), Milestone 14 Snappy UI & Perceived Speed (`loading.tsx` skeletons, lightweight `getTripRoleCounts`, zero-teardown MapLibre maps, lifted optimistic trip state, and theme-aware transitions), and Milestone 15 Natural AI Planner & Pre-Apply Draft Editing (`QuickTweak`, local staged batch `overrides`, `PrepIdeaProposals` subset selection, `/trips/new` conversational `update_item`/`delete_item`, 1-click **Ask AI** + `supersedeOpIds`, `uiContext`, and exact Chat ↔ Plan jumps) are implemented (see [README.md](README.md) for setup and what is built).

- [`PRD.md`](PRD.md): product scope, flows, requirements (`ACCESS-*`, `DASH-*`, `ATLAS-*`, `CHAT-1`–`CHAT-12`, `GMAIL-1`–`GMAIL-8`, `PLAN-*`, `FLIGHT-*`, `PREP-*`, `IDEA-*`, `BOOK-*`, `TRIP-*`, `THEME-*`, `MAP-*`, `BUDGET-1`–`BUDGET-11`), assumptions, and open decisions.
- [`docs/design/technical-design.md`](docs/design/technical-design.md): architecture, data model, API contracts, domain rules, in-app AI provider adapter, security, testing. Design-phase history is in `docs/design/archive/`.
- [`docs/implementation-handoff.md`](docs/implementation-handoff.md): one page on current state, how to run it, next steps and open decisions.
- [`docs/design/atlas-v1.md`](docs/design/atlas-v1.md) and [`docs/design/trip-page-v1.md`](docs/design/trip-page-v1.md): dashboard globe, trip page, day map, costs, panels, `/settings`, `/trips/new`, and AI chat dock.
- [`docs/design/themes-v1.md`](docs/design/themes-v1.md): the three themes (Paper, Instrument, Archipelago): role tokens, type, shape, motion and the `/settings` theme picker, with reference boards in `docs/design/themes/`.
- `.codex/skills/`: focused workflows for design, feature development, UI, backend, testing, and review.

Stack: Next.js 16 (App Router, `src/proxy.ts`), React 19, TypeScript (strict), Auth.js v5 with the Kysely adapter and database sessions, Kysely 0.28 on PostgreSQL (`pg`), zod for input validation, d3-geo canvas globe, Vitest 3 with embedded PostgreSQL. Structure (details in README): `src/app` holds routes only; screens live in `src/features/<feature>/<Component>/` with child components nested inside; shared building blocks in `src/components/ui` and `src/components/layout`; global CSS in `src/styles`; the server in `src/server/{core,auth,modules/<feature>}` with services, repositories and mappers; `src/server/auth/access.ts` is the authorization boundary.

## Product and architecture constraints

- Follow the sequence **PRD → technical design → implementation → testing → code review**. Update product/design documents when implementation changes a material decision.
- The PRD defines scope. Keep later milestones—live weather/flight data, booking, persistent binary document/PDF storage, split payments/settlement, offline write/sync, and simultaneous CRDT co-editing—out of MVP changes unless the user explicitly changes scope.
- The in-app AI planner (`CHAT-1`–`CHAT-12`) connects to a server-configured OpenAI-compatible endpoint (`AI_BASE_URL`, e.g., `CLIProxyAPI` `/v1/responses` or `/v1/chat/completions`) and degrades cleanly when unconfigured. For plain AI turns (`CHAT-5`), the AI can never mark an item `Booked`, set `confirmationRef`, or mark prices as confirmed quotes. Under `GMAIL-4`/`GMAIL-6`/`GMAIL-8` and `BOOK-7`/`CHAT-12`, a staged proposal backed by server-verified `emailEvidence` (from a Gmail message read during the turn) or `uploadEvidence` (from an in-memory parsed PDF or pasted confirmation text attached on the turn) may propose `Booked` (subject to `FLIGHT-2`), a confirmed price quote, and `confirmationRef` (attaching a server-built Gmail deep link only for `emailEvidence`) for explicit user confirmation — plus an unchecked-by-default user-controlled `recordPaid` checkbox on verified `quote` items — while `apply_small_change` is hard-locked whenever Gmail content or an uploaded booking enters context. Across all turns, the AI can never autonomously set `paidPrice`, downgrade a user-`Booked` item's booking state, supply raw coordinates or map URLs (`MAP-2` auto-pin runs server-side), or manage sharing/roles or delete a trip/account. Larger/structural/destructive changes (plus `add_checklist_items`, `add_ideas`, and `promote_idea`) always stage validated proposals rendered on the trip page for explicit user confirmation.
- Treat trip content and AI chat messages as private. Follow the technical design’s authentication, per-trip authorization, invitation, no-store, logging, and deletion requirements. A viewer is read-only (denied on all AI chat endpoints) and access is tied to an accepted grant.
- AI prices are estimates; stored `plan_items` prices never mutate and per-currency totals remain exact (`BUDGET-6`–`BUDGET-9`). Display-only multi-currency budget comparisons (`BUDGET-10`) use per-trip `trip_exchange_rates` with exact `BigInt` half-up conversion (`convertExactDecimal`) and send only ISO 4217 currency codes upstream during reference-rate refreshes; never present AI suggestions as confirmed bookings, current prices, or availability.
- A flight item represents one segment. Preserve airport-local dates, times, and IANA zones; non-flight items inherit the trip zone only when no item zone is supplied.

## General engineering approach

- Read the relevant PRD/design sections and inspect existing code before editing.
- Search for an existing component, helper, service, route pattern, or style before adding another.
- Keep the scope to what the requirement needs, but fix the root cause the way the codebase intends. Never add a quick fix, workaround or special case that the next agent could copy; if the right fix is bigger than the task, stop and say so. Avoid speculative abstractions, new dependencies, unrelated refactors, and infrastructure without a demonstrated need.
- Keep product requirements, assumptions, and implementation choices distinct. Do not invent user needs or treat proposed architecture as already implemented.
- Make consequential assumptions explicit and record material design changes in the technical design.
- Preserve existing names, file organization, error handling, and data-access patterns once implementation establishes them.

## Keeping the docs short

- Each doc describes the current state. Change the relevant section in place and delete what it replaces; do not append dated notes, change logs or "implementation notes" tables. Git keeps the history.
- The PRD says what the product must do and why, by requirement ID. UI mechanics (sizes, timings, layout, wording) belong in `atlas-v1.md` or `trip-page-v1.md`; architecture and contracts belong in the technical design. Say each thing once and link by requirement ID or section name, never by section number.
- The handoff stays about one page: replace its status, next steps and open decisions rather than adding to them. Commit and branch history belongs in git, not the handoff.

## UI principles

- Reuse the implemented design system and shared components. Keep the style hierarchy: **global tokens → reusable global styles → shared components → component-specific CSS**.
- Every component has its own folder with `Name.tsx` and `Name.module.css`, nested under the component that uses it. Shared styles are tokens, element defaults and a few utilities in `src/styles`; shared controls are components in `src/components/ui`. Use tokens instead of raw values, no fixed inline styles, and no Tailwind or other styling method. See the `frontend-ui` skill.
- Prefer semantic HTML, meaningful component/class names, and CSS classes over unnecessary inline styles. Avoid duplicated common styling.
- Preserve consistency and consider keyboard use, focus, labels, error/loading/empty states, and responsive layouts.
- See [frontend-ui](.codex/skills/frontend-ui/SKILL.md) for detailed UI work.

## Workflow skills

Use the focused project skills when their workflow applies:

- [technical-design](.codex/skills/technical-design/SKILL.md) for PRD-to-design work.
- [feature-development](.codex/skills/feature-development/SKILL.md) to coordinate implementation.
- [frontend-ui](.codex/skills/frontend-ui/SKILL.md) for UI changes.
- [backend](.codex/skills/backend/SKILL.md) for server, API, auth, and persistence changes.
- [testing](.codex/skills/testing/SKILL.md) for test selection and execution.
- [code-review](.codex/skills/code-review/SKILL.md) for an independent review.

Skills add task-specific workflow; they do not override the PRD or this project guide.

## Validation

Use the package scripts: `npm run format` (Prettier, 120 columns, `--log-level warn`, for TypeScript and JavaScript; `npm run format:check` only checks), `npm run lint`, `npm run typecheck`, `npm test` (unit including `tests/unit/css-integrity.test.ts` and PostgreSQL integration with quiet `--reporter=dot`; `npm run test:unit` / `npm run test:db` / `npm run test:verbose` separately), `npm run build`, and `npm run e2e:smoke` (`scripts/e2e-harness.ts` isolated embedded-PG + headless Chrome 3-theme smoke check; pass `-- --build` to rebuild first). Database tests start their own embedded PostgreSQL. Local development is `npm run dev`, which starts the embedded database when needed and applies migrations first (`scripts/dev.ts`); `npm run db:start`, `npm run db:migrate` and `npm run dev:app` run each part alone (see README). `npm run db:seed:hawaii` loads test trips that cover every trip-page state (`scripts/demo-trips.ts`); when a feature adds a new state, add it there and to `tests/db/demo-seed.test.ts`.

## Change hygiene and done criteria

- Keep each change focused; review the files you changed and remove temporary/debug code.
- Do not overwrite user work or use destructive Git operations. Check workspace and version-control state before relying on Git.
- Before finishing, verify the requested requirements are addressed, documentation and contracts agree, relevant validation passes, and remaining assumptions or blockers are stated.
