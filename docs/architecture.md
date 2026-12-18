# Architecture: PR Review Copilot

> **Status:** Planned (Awaiting Approval before Scaffolding & Coding)  
> **Source Spec:** [system-design.md](./system-design.md)

---

## 1. Component Architecture

```mermaid
flowchart TB
  subgraph Browser["Browser (Developer)"]
    UI["React + Vite + Tailwind UI"]
  end

  subgraph Vercel["Vercel Edge"]
    Proxy["Static Hosting and /api/* Rewrite Proxy"]
  end

  subgraph Render["Render (Node + Express + TypeScript)"]
    direction TB
    MW["Middleware (Auth JWT, Zod Validate, Rate Limit, Error Handler)"]
    Routes["Express Routes (/health, /auth, /github, /reviews, /account)"]
    Services["Domain Services (Auth, Consent, Crypto/PAT, GitHub, Review, Audit)"]
    AgentMod["Agent Module (@google/adk Runner + Read-Only Tools)"]
    SSE["SSE Stream Manager and Event Persister"]
  end

  subgraph Data["Supabase Postgres"]
    Prisma["Prisma ORM (Migrations + Strict user_id Scoping)"]
  end

  subgraph External["External APIs"]
    Gemini["Gemini API (via @google/adk + GEMINI_API_KEY)"]
    GitHub["GitHub REST API (Read PR / Post Approved Comments Only)"]
  end

  UI -->|"First-party HTTPS + httpOnly Cookie"| Proxy
  Proxy -->|"/api/* Forwarded"| MW
  MW --> Routes
  Routes --> Services
  Routes --> SSE
  Services --> Prisma
  Services -->|"Read PR or Post Approved Findings"| GitHub
  Services -->|"Start Review Run"| AgentMod
  AgentMod -->|"Model Inference"| Gemini
  AgentMod -->|"Scoped Read-Only File Snapshot Queries"| Prisma
  AgentMod -->|"Emits Trace Events"| SSE
  SSE -->|"Persist run_steps"| Prisma
  SSE -->|"text/event-stream"| Proxy
```

### Key Architectural Boundaries

- **First-party cookies:** Vercel rewrites `/api/*` to the Render backend so the `HttpOnly`, `SameSite=Lax` JWT cookie stays first-party.
- **No agent write path:** `@google/adk` tools only read stored file/diff snapshots scoped to `(runId, userId)`. GitHub writes (`POST /repos/.../reviews`) live strictly inside `server/src/services/github.service.ts` and execute only when the user explicitly triggers publish on `approved` findings.
- **Strict startup validation:** `server/src/config/env.ts` validates all environment variables via Zod on boot and exits non-zero if any required secret or config is missing/invalid.

---

## 2. Repository & Folder Structure

Monorepo layout using npm workspaces (`client` and `server`) with shared root TypeScript, ESLint, and Prettier standards:

```text
/
├── AGENTS.md                        # Project rules & ADK safety rules
├── CLAUDE.md                        # Identical project rules mirror
├── .env.example                     # Documented env vars (no real secrets)
├── .eslintrc.cjs / eslint.config.js # Shared ESLint config (strict TS rules)
├── .prettierrc                      # Shared Prettier formatting rules
├── package.json                     # Workspace scripts (dev, build, lint, typecheck, test)
├── docs/
│   ├── system-design.md             # Product, flows, threat model, risks
│   └── architecture.md              # This architecture & scaffold plan
│
├── client/                          # Frontend: React + Vite + React Router + Tailwind
│   ├── package.json
│   ├── tsconfig.json                # TypeScript strict: true
│   ├── vite.config.ts               # Dev proxy /api -> localhost backend
│   ├── vercel.json                  # Prod /api/* rewrite to Render backend
│   ├── index.html
│   └── src/
│       ├── main.tsx
│       ├── App.tsx                  # React Router routes & auth guard
│       ├── api/                     # Typed fetch wrappers + SSE EventSource client
│       ├── components/              # TraceViewer, FindingCard, DiffViewer, ConfirmModal
│       ├── pages/                   # Login, SignupConsent, Dashboard, ReviewDetail, Settings
│       └── types/                   # Shared UI DTO types
│
└── server/                          # Backend: Node + Express + Zod + Prisma + @google/adk
    ├── package.json
    ├── tsconfig.json                # TypeScript strict: true
    ├── prisma/
    │   ├── schema.prisma            # Postgres models + UUIDs + FK indexes
    │   ├── migrations/              # Prisma migration history
    │   └── seed.ts                  # 2-user isolation seed script
    ├── src/
    │   ├── index.ts                 # HTTP server entrypoint (calls validated env first)
    │   ├── app.ts                   # Express app factory (testable without binding port)
    │   ├── config/
    │   │   └── env.ts               # Zod env schema failing loudly at startup
    │   ├── lib/
    │   │   ├── prisma.ts            # Singleton PrismaClient
    │   │   └── crypto.ts            # AES-256-GCM encrypt/decrypt for GitHub PAT
    │   ├── middleware/
    │   │   ├── auth.middleware.ts   # Verify httpOnly JWT cookie -> req.user
    │   │   ├── validate.middleware.ts # Generic Zod body/params/query validator
    │   │   ├── rateLimit.middleware.ts # Brute-force protection on auth routes
    │   │   └── error.middleware.ts  # Redacted error responses (no secret/stack leaks)
    │   ├── routes/
    │   │   ├── health.routes.ts     # GET /api/health
    │   │   ├── auth.routes.ts       # Signup (+consent), Login, Logout, Me
    │   │   ├── github.routes.ts     # Save/delete encrypted PAT
    │   │   ├── reviews.routes.ts    # Submit PR/upload, SSE stream, approve/reject, publish
    │   │   └── account.routes.ts    # Export JSON, Delete account
    │   ├── services/
    │   │   ├── auth.service.ts      # bcrypt (cost 12), lockout tracking, JWT minting
    │   │   ├── consent.service.ts   # Record immutable consent versions
    │   │   ├── github.service.ts    # Read PR diff; post user-approved comments only
    │   │   ├── review.service.ts    # Create review_runs, enforce user_id scoping, verify findings
    │   │   ├── sse.service.ts       # Manage SSE subscribers, heartbeats, replay from run_steps
    │   │   └── audit.service.ts     # Write scrubbed audit_logs (no PII)
    │   └── agent/
    │       ├── adkRunner.ts         # @google/adk Runner lifecycle, timeout & step budgets
    │       ├── reviewAgent.ts       # LlmAgent definition + untrusted-data prompt framing
    │       ├── tools.ts             # Read-only tools (list_files, read_file_lines, search_code)
    │       └── schemas.ts           # Zod validation for structured findings & line bounds
    └── tests/
        ├── health.test.ts
        ├── env.test.ts
        └── isolation.test.ts        # Cross-user IDOR tests using 2 seeded users
```

---

## 3. Agent & Live Trace Architecture

```mermaid
sequenceDiagram
  actor User
  participant UI as "React UI (EventSource)"
  participant API as "Express API (/reviews)"
  participant Runner as "ADK Runner (InMemoryRunner)"
  participant Agent as "ADK LlmAgent (Gemini)"
  participant Tools as "Read-Only Code Tools"
  participant DB as "Postgres (run_steps & findings)"
  participant SSE as "SSE Stream Manager"

  User->>UI: Submit PR URL or Upload Files
  UI->>API: POST /api/reviews (httpOnly JWT)
  API->>DB: Save review_runs + file snapshots (status: queued)
  API-->>UI: 201 { runId }

  UI->>API: GET /api/reviews/:runId/stream (SSE)
  API->>API: Verify JWT + ownership (user_id)
  API->>Runner: Start run (AbortController + max tool budget)
  Runner->>Agent: Prompt + untrusted code delimiters

  loop Bounded Inspection Loop
    Agent->>Tools: Request read-only tool (list_files / read_file_lines / search_code)
    Tools->>DB: Query snapshots WHERE run_id AND user_id
    DB-->>Tools: Numbered lines (bounded slice)
    Tools-->>Agent: Observation (tagged as untrusted data)
    Runner-->>SSE: Emit ADK event (plan / tool_call / observation)
    SSE->>DB: Persist run_steps (seq, kind, payload)
    SSE-->>UI: Push SSE frame (id: seq, event, data)
  end

  Agent-->>Runner: Final structured findings JSON
  Runner-->>API: Completion event
  API->>API: Zod validate + verify file_path & line_start..line_end
  API->>DB: Insert findings (status: pending) + mark run completed
  SSE->>DB: Persist final run_step
  SSE-->>UI: Push final + completed SSE event
  UI-->>User: Render trace + findings for human Approve/Reject
```

### Flow Mapping (`User -> API -> ADK Runner -> LlmAgent -> tools -> events -> SSE stream -> UI`)

1. **User -> API:** User submits a PR URL or up to 20 UTF-8 files (`<= 2 MB`). API validates auth, ownership, and input via Zod, stores the run, and accepts an SSE subscription on `GET /api/reviews/:id/stream`.
2. **API -> ADK Runner -> LlmAgent:** Express hands the `runId` and `userId` to `adkRunner.ts`, which instantiates an ADK `Runner` (such as `InMemoryRunner`) with `GEMINI_API_KEY` read automatically from `.env` by `@google/adk`.
3. **LlmAgent -> Tools:** `LlmAgent` plans its review and invokes only local, read-only tools bound in-memory to `(runId, userId)`. No tool has network write access or filesystem write access.
4. **Tools -> Events -> SSE Stream -> UI:** Every ADK `Runner` event is normalized into a `run_steps` record (`plan`, `tool_call`, `observation`, `error`, `final`), persisted sequentially (`seq`), and flushed immediately over SSE with `Last-Event-ID` replay support and 15s heartbeats.

> **ADK Implementation Gate:** Per project rules, before writing any file in `server/src/agent/`, we will install `@google/adk`, inspect `node_modules/@google/adk` (`README.md` and `.d.ts` files), and list the exact verified exports to you prior to coding.

---

## 4. Planned Execution Phases (For Approval)

### Phase 1: Project Scaffold, Tooling, Env Validation & Health Endpoint

- Initialize root workspace (`package.json`), `/client` (React + Vite + React Router + Tailwind + TS strict), and `/server` (Node + Express + Zod + TS strict).
- Configure ESLint, Prettier, and TypeScript `strict: true` across both packages.
- Create `.env.example` documenting `GEMINI_API_KEY`, `DATABASE_URL`, `JWT_SECRET`, `ENCRYPTION_KEY`, `CLIENT_ORIGIN`, `NODE_ENV` (plus `DIRECT_URL` if needed for Prisma migrations on Supabase).
- Implement Zod env validation (`server/src/config/env.ts`) that fails loudly at startup on missing/invalid vars.
- Implement `GET /api/health` + automated tests, lint, typecheck, and run the server to prove `/api/health` works.

### Phase 2: Database Design & Prisma Migrations

- Configure Prisma schema (`server/prisma/schema.prisma`) with UUID primary keys, `created_at`, `updated_at`, and explicit indexes on every foreign key for:
  - `users` (`email` unique, `password_hash`, `failed_logins`, `locked_until`, `email_verified`)
  - `consents` (`user_id`, `type` `[terms|privacy|cookies_essential]`, `version`, `granted_at`, `ip_hash`, `user_agent`)
  - `github_credentials` (`user_id`, `encrypted_token`, `iv`, `auth_tag`, `scopes`)
  - `review_runs` (`user_id`, `source_type`, `source_ref`, `status`)
  - `run_steps` (`run_id`, `seq`, `kind` `[plan|tool_call|observation|error|final]`, `payload` JSON)
  - `findings` (`run_id`, `file_path`, `line_start`, `line_end`, `severity`, `title`, `explanation`, `suggested_fix`, `evidence_snippet`, `verified` boolean, `status` `[pending|approved|rejected|posted]`)
  - `audit_logs` (`user_id`, `action`, `created_at` — zero PII/personal data)
  - _(Note to confirm: adding a `review_files` child table linked to `review_runs` to hold uploaded file text / PR diff snapshots for the agent's read-only tools.)_
- Enforce `user_id` ownership filtering on all query helpers, generate initial Prisma migration, and add `prisma/seed.ts` with 2 users + isolation verification tests.

---

## 5. Questions / Confirmations Before Coding

1. **Dependencies:** Per `AGENTS.md` ("Ask before adding a dependency"), approving this plan also approves installing the Phase 1 & 2 stack dependencies (`express`, `zod`, `cors`, `helmet`, `dotenv`, `prisma`, `@prisma/client`, `typescript`, `eslint`, `prettier`, `vitest`/`supertest`, `react`, `react-router-dom`, `tailwindcss`, `vite`, etc.). We will ask separately before adding `@google/adk`, `bcrypt`, `jsonwebtoken`, or `express-rate-limit` if you prefer per-phase approval, or approve them together now.
2. **File Snapshot Storage:** Confirm whether we may include a `review_files` table (`run_id`, `user_id`, `file_path`, `content`, `diff_hunk`, `line_count`) in the Phase 2 Prisma migration so uploaded code and PR diffs are stored safely in Postgres for the read-only agent tools.
3. **Database Connection for Migrations:** Confirm if you have a local/Supabase Postgres `DATABASE_URL` ready for Phase 2 migration testing, or if we should verify Prisma migration SQL generation + client/unit tests first until you provide `.env`.
