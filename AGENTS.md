# Travel Planner

Next.js 16 (App Router), React 19, TypeScript, Auth.js v5, Kysely + PostgreSQL, Zod, CSS Modules, Vitest (embedded PostgreSQL).

- Routes: `src/app/` (API routes in `src/app/api/`)
- UI: `src/features/`, `src/components/ui/`, `src/components/layout/`, `src/styles/`
- Domain & server: `src/shared/`, `src/server/{core,auth,modules}/`
- Tests: `tests/unit/` and `tests/db/`

Validation scripts: `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test` (`npm run test:unit`, `npm run test:db`), `npm run build`.
