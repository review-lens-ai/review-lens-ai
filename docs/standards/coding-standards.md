# Coding Standards

Rules for developers and AI coding tools.

Engineering philosophy is located in [Engineering Philosophy](philosophy.md).

## 1. Repository layout

```
review-lens-ai/
├── frontend/src/
│   ├── app/              # Pages, layouts, routes
│   │   └── _components/  # Reusable UI components (shadcn primitives in ui/)
│   ├── lib/              # API clients, utilities
│   └── proxy.ts          # Redirects signed-out users to /login
├── backend/
│   ├── app/
│   │   ├── main.py       # FastAPI entry point
│   │   ├── worker.py     # Background worker entry point
│   │   ├── auth.py       # Supabase token verification, ownership checks
│   │   ├── platforms.py  # Checks and reads the Maps link
│   │   ├── core/         # config.py (env vars, secrets), errors.py
│   │   ├── api/          # HTTP endpoints, mounted on router.py
│   │   ├── schemas/      # Request/response shapes
│   │   ├── repositories/ # All SQL, filtered by owner
│   │   ├── services/     # Processing logic
│   │   ├── adapters/     # External providers (SerpApi)
│   │   ├── db/           # Migration runner
│   │   └── fixtures/     # Recorded provider responses for tests
│   └── tests/            # api, auth, db, unit
├── contracts/            # Example API responses both apps test against (test data only)
├── supabase/migrations/  # Version-controlled SQL
├── docs/
│   ├── architecture/     # System design, diagrams (start at architecture.md)
│   └── standards/        # Coding, philosophy, AI-assisted development, guardrails, UI/UX
├── scripts/              # setup, dev, check, migrate, branch protection
└── .github/              # CI workflow, PR template
```

## 2. Naming

Follow each language's standard: PEP 8, common TypeScript conventions, Postgres snake_case. Ruff (`N` rules) and ESLint (`@typescript-eslint/naming-convention`, `eslint-plugin-check-file`) enforce what they can. Object properties are not checked, since JSON fields are snake_case (see API).

### Domain glossary

Use these terms everywhere. No synonyms.

| Concept | Code | Table |
|---|---|---|
| Thing being analyzed | `AnalysisTarget` | `analysis_targets` |
| One ingestion attempt | `IngestionRun` | `ingestion_runs` |
| Normalized review | `Review` | `reviews` |
| Skipped record | `IngestionRejection` | `ingestion_rejections` |
| Saved question and its response | `Question` | `questions` |
| Generated slide story of a target's reviews | `ReviewStory` | `review_stories` |

### Code

- Schemas: `<Entity>Create`, `<Entity>Response`.
- Identifiers: camelCase; PascalCase for components and types; UPPER_CASE for constants.
  The exported component is PascalCase even though its file is kebab-case:
  `status-badge.tsx` exports `StatusBadge`.
- TypeScript files: kebab-case everywhere (`status-badge.tsx`, `api-client.ts`),
  enforced by the `check-file` lint rule with no exceptions. Shared components live in
  `src/app/_components/` (shadcn primitives in `src/app/_components/ui/`). Use that
  folder, not `src/components/`, so shadcn's generated kebab-case files fit.
- Next.js routes: lowercase folders, private folders prefixed `_`, reserved file names only (`page.tsx`, `layout.tsx`).

### Database

- Tables plural, columns snake_case.
- Primary key `id`. Foreign keys `<singular>_id`.
- Timestamps `<event>_at`.
- Enum values UPPERCASE.
- Migrations: `<timestamp>_<action>_<object>.sql`, e.g. `20261023120000_create_analysis_targets.sql`.

### API

- Paths: `/api/v1` prefix, plural nouns, kebab-case.
- Query params and JSON fields: snake_case. Matches Python and the database, no conversion layer.
- Mount every router on `api_router` (`app/api/router.py`). It adds the `/api/v1` prefix and requires a verified user (S1-BR-004).
- Public endpoints (e.g. `/health`) live outside `api_router`.
- Declare the errors a route returns with `error_responses(...)` (`app/core/errors.py`). The contract test (`tests/api/test_openapi_contract.py`) fails if one is missing.
- The frontend's API types and hooks are generated from the backend's spec by Orval (`frontend/src/lib/generated/api.ts`). After changing a route or schema, run `npm run api:generate` in `frontend/` and commit `openapi.json` and `src/lib/generated/`. Never edit them by hand: `scripts/check.sh` (and CI) fails when they are out of date.
- Components get server data from hooks, never by calling `apiFetch` or `fetch` themselves: a generated hook directly, or a hook in `frontend/src/lib/hooks/` when the page needs more (polling, paging, a shared list). A 401 is handled once, by `QueryProvider`; don't handle it per component.

### Environment variables

- UPPER_SNAKE_CASE.
- Browser-visible: `NEXT_PUBLIC_` prefix, public values only.
- Secrets: backend only, never `NEXT_PUBLIC_` (S1-BR-011).
- Source of truth: `backend/.env.example`, `frontend/.env.example`.

### Tests

- Files: `test_<module>.py`, `<kebab-case-name>.test.tsx` (e.g. `status-badge.test.tsx`).
- Names: `test_<subject>_<expected_result>`, e.g. `test_user_b_cannot_read_user_a_target`.
- Fixtures: `<provider>_<scenario>.json`.

### Git

- Branches, PRs: `<type>/<SNUM>-<description>`, e.g. `feat/S1-001-create-target`.
  A branch covering several stories lists them all: `feat/S1-006-S1-007-quality-and-ci`.
- Commits: `<type>/<description>`, e.g. `fix/regenerate npm lockfile`.
  Story IDs go in the body as `Refs: S1-006` (several allowed), not the subject.
- Types: feat, fix, test, chore, docs, ci.

## 3. Formatting and linting

- Frontend: ESLint + Prettier
- Backend: Ruff

## 4. Error handling

TBD.

## 5. API responses

- Lists: `{"items": [...]}`.
- A list that can grow without bound (e.g. reviews) is paginated: `?limit=&offset=`,
  default 50, max 100. The response adds `total`, `limit` and `offset`.
  The ordering ends with a unique column (`id`), so pages never overlap or skip a row.
- On a paginated list, `items` is one page, not everything. Clients read `total` to
  know there is more; a client that ignores it shows a partial list as if complete.
- Small lists (e.g. a user's targets) stay plain `{items}`. Two shapes is the
  tradeoff for paging only what needs it.
- Offset paging is a choice for this project's size, not a rule. Rows shift when
  new data arrives mid-paging, and deep offsets get slow. If a list needs infinite
  scroll or gets large, switch it to cursor paging (`?after=<last id>`).

## 6. Logging

- Backend (FastAPI, worker): Python's standard `logging` module.
- Frontend: Next.js standard logging for now.
- Persist pipeline stage checkpoints (completion status, failure details) in the database.
- Never log credentials, secrets or sensitive user data.

## 7. Dependencies

New dependencies must be approved by the team. In the PR, link the official source and justify it.

- **Necessary:** no existing solution does the job.
- **Real:** verified against official documentation.
- **Secure:** no known vulnerabilities, actively maintained.
- **Established:** widely adopted, well supported.

## 8. Testing

### Changed-code coverage

A pull request into `dev` fails CI if the lines it adds or changes are less than **80%**
covered by tests. Old untested code does not block it; only the lines in the PR count.

| | |
|---|---|
| Mechanism | `pytest-cov` (backend) and `@vitest/coverage-v8` (frontend) record which lines the tests run. `diff-cover` compares that with the PR's git diff. |
| Policy | At least 80% of changed lines covered, checked **separately** for the backend and the frontend, so a large backend change cannot hide an untested frontend one. Line and branch coverage. |
| Where it runs | The `Changed-code coverage` step of the required `check` job, on pull requests into `dev` only. A `dev` → `main` PR is a whole release, already checked on its way into `dev`. |
| Run it locally | `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres ./scripts/coverage.sh` (needs the test database; compares against `origin/dev`, or set `COVERAGE_BASE`) |

Excluded, and why:

- `frontend/src/app/_components/ui/`: shadcn components, generated and not written by us.
- `frontend/src/lib/generated/`: the API client Orval generates from the backend's spec
  (`npm run api:generate`). Not written by us, and checked by CI for being up to date instead.
- Test code (`backend/tests/`, `frontend/src/test/`, `*.test.*`): it is the tests, not the
  behavior under test.

Every other source file counts, including pages no test loads yet: they show as 0%, not as
missing. Coverage shows that a line ran, not that a test checked it, so reviewers still judge
whether the tests assert the right behavior.

### Frontend

Two kinds of tests. `npm test` runs both, and CI runs `npm test`.

| Kind | File name | Covers | Runs in | Run alone |
|---|---|---|---|---|
| Unit | `<module>.test.ts` | One function, e.g. `lib/ingestion-runs.ts` | Node | `npm run test:unit` |
| Integration | `<page>.integration.test.tsx` | A whole page: render it, click, check what it shows | jsdom (a pretend browser) | `npm run test:integration` |

Tools:

- **Vitest** runs the tests.
- **React Testing Library** renders a page and finds and clicks things the way a user would
  (by role and visible text, not by CSS class).
- **MSW** (Mock Service Worker) plays the backend: each test lists the endpoints the page
  calls and what they return. Nothing leaves the test.

Shared test code lives in `frontend/src/test/`. Use it instead of writing your own copy:

| File | What it gives you |
|---|---|
| `factories.ts` | `ingestionRun({...})`, `target({...})`: a valid object, with only the fields you pass changed |
| `responses.ts` | `jsonResponse(body, status)`, `apiErrorResponse(status, code, message)` |
| `server.ts` | The MSW `server` and the fake `API` base URL |
| `integration-setup.ts` | Runs around every integration test: starts MSW, clears the page and handlers after each test |
| `index.ts` | Everything above plus Testing Library and MSW, so an integration test has one import: `from "@/test"` |

When a backend type gains a field, add it to `factories.ts` once.

#### Writing an integration test

Example: `frontend/src/app/targets/[id]/page.integration.test.tsx`.

1. **Mock what the page uses but the test doesn't cover** with `vi.mock(...)` at the top of the
   file, e.g. `next/navigation` (router, URL params) and the Supabase client.
2. **Set up the backend** with `server.use(...)`, one handler per endpoint the page calls:

   ```ts
   server.use(
     http.get(`${API}/api/v1/targets/${TARGET_ID}`, () => jsonResponse(target({ id: TARGET_ID }))),
     http.post(`${API}/api/v1/targets/${TARGET_ID}/ingestion-runs`, () =>
       apiErrorResponse(409, "CONFLICT", "Already running."),
     ),
   );
   ```

   If the page calls an endpoint with no handler, the test fails and names the request.
   When several tests open the same page, put these handlers in one helper in the test file.
3. **Render, wait, act, check:** `render(<Page />)`, wait for it to load with
   `await screen.findBy...`, click with `fireEvent.click(...)`, then check what the user sees.
4. To change what the backend returns partway through a test, call `server.use(...)` again.
   The newest handler wins.

#### Limits

- Integration tests check the page with a fake backend. They don't check the real backend or
  the deployed app.
- They are tied to the whole page, so a change to an unrelated part of the page (its heading,
  another request) can break them. Logic that can be tested on its own belongs in a unit test.
