# Testing & CI Guide: PR Review Copilot

> **Rule:** Never modify production code under test solely to make a failing test pass. Report uncovered bugs directly and fix the underlying code.

---

## 1. Test Pyramid

| Layer                                        | Location                                                                                                                       | Runner                                     | Target & Dependencies                                                                                                                                |
| :------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unit Tests (`/services` & pure helpers)**  | `server/tests/services.test.ts`, `server/tests/env.test.ts`                                                                    | Vitest (`npm --workspace=server run test`) | `AuthService`, `AccountService`, `GitHubService`, `AuditService`, Zod env validation, crypto/password helpers against `InMemoryDatabase`             |
| **Endpoint & Agent Integration (In-Memory)** | `server/tests/auth.test.ts`, `server/tests/agent.test.ts`, `server/tests/api-endpoints.test.ts`, `server/tests/health.test.ts` | Vitest + Supertest                         | Real Express `createApp()`, real `bcrypt`, `jsonwebtoken`, `helmet`, `cors`, `@google/adk` `InMemoryRunner` with `StubLlm` & mocked `GitHubPrClient` |
| **Endpoint Integration (Real Postgres)**     | `server/tests/postgres-integration.test.ts`                                                                                    | Vitest + Supertest + `PrismaClient`        | Every endpoint tested against a real PostgreSQL instance (`TEST_DATABASE_URL`) after `prisma migrate deploy`                                         |
| **Frontend Component Tests**                 | `client/src/__tests__/auth-ui.test.tsx`, `client/src/__tests__/runs-ui.test.tsx`                                               | Vitest + React Testing Library (`jsdom`)   | Auth forms, cookie banner, legal pages, dashboard, run detail trace/evidence/modal, settings                                                         |
| **End-to-End (E2E) Tests**                   | `e2e/pr-review.spec.ts`                                                                                                        | Playwright (`Chromium`)                    | Real browser -> Vite -> Express API -> ADK `InMemoryRunner` (`StubLlm`) -> SSE -> mocked GitHub                                                      |

---

## 2. Running Tests Locally

### Fast Unit, Component & In-Memory Integration Tests

```bash
npm test
```

### Real Postgres Integration Tests

Set `TEST_DATABASE_URL` (or `DATABASE_URL`) pointing to a disposable test Postgres database, apply migrations, and run with `RUN_PG_TESTS=1`:

```bash
npx --workspace=server prisma migrate deploy
RUN_PG_TESTS=1 TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pr_review_test npm --workspace=server run test -- tests/postgres-integration.test.ts
```

_(When `RUN_PG_TESTS` / `TEST_DATABASE_URL` is not set locally, `postgres-integration.test.ts` is skipped cleanly while CI runs it unconditionally against a Postgres 16 service container.)_

### Playwright End-to-End Tests

```bash
npx playwright install chromium
npm run test:e2e
```

The Playwright test harness boots:

- An isolated Express test server (`e2e/testServer.ts`) with `InMemoryDatabase`, `StubLlm`, and a mocked `GitHubPrClient` on port `4099`
- Vite dev server on port `5199` proxying `/api` to `4099`

Covered E2E flows:

1. **Signup with consent:** Visits `/signup`, checks both Terms and Privacy checkboxes, submits, and confirms verification notice.
2. **Run review & watch live trace:** Logs in, saves an encrypted GitHub PAT in `/settings`, submits a PR URL on `/dashboard`, navigates to `/runs/:id`, and observes `Plan -> Tool call -> Observation -> Final summary` trace steps and verified finding evidence.
3. **Approve & post to mocked GitHub:** Approves the verified finding, opens the confirmation modal, verifies preview text, clicks Confirm, and verifies the posted status + mocked GitHub call.

---

## 3. GitHub Actions CI Pipeline (`.github/workflows/ci.yml`)

Runs on every `push` and `pull_request` in strict order:

1. **Install:** `npm ci` + `prisma generate`
2. **Lint:** `npm run lint` + `npm run format:check`
3. **Typecheck:** `npm run typecheck`
4. **Tests:**
   - Applies Prisma migrations to a `postgres:16` service container (`pr_review_test`)
   - Runs `npm test` with `RUN_PG_TESTS=1` and `TEST_DATABASE_URL`
   - Runs Playwright E2E (`npm run test:e2e`)
5. **Security Audit:** `npm audit --omit=dev --audit-level=high` (plus full audit report)
6. **Build:** `npm run build`

---

## 4. Pre-Commit Secret Scanning (`gitleaks`)

Secret scanning is configured in:

- `.gitleaks.toml` — scanner rules (allowlists `.env.example` placeholder strings only)
- `.pre-commit-config.yaml` — for `pre-commit` framework users (`pre-commit install`)
- `.githooks/pre-commit` — native Git hook running `gitleaks protect --staged --verbose --redact`

To enable locally after `git init`:

```bash
git config core.hooksPath .githooks
# or using pre-commit:
pre-commit install
```
