# First-Deploy Runbook: PR Review Copilot

> **Scope:** Step-by-step manual deployment instructions for:
>
> - **Database:** Supabase Postgres (**Mumbai / `ap-south-1`**) connected strictly via Prisma (`DATABASE_URL` pooled + `DIRECT_URL` direct/session). We do **not** use `@supabase/supabase-js`, Supabase Auth, or Supabase Storage anywhere.
> - **Backend:** Render Web Service (`Root Directory: server`).
> - **Frontend:** Vercel (`Root Directory: client`).

> **Note:** Do not auto-deploy from scripts; follow the click-by-click steps below in each dashboard.

---

## 0. Generate Cryptographic Secrets Locally (Run Once)

Run these commands locally and store the output temporarily in a password manager. Never commit secrets to git.

```bash
# 1. JWT_SECRET (48 bytes hex = 96 chars)
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# 2. ENCRYPTION_KEY (exactly 32 bytes hex = 64 hex chars for AES-256-GCM)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. TOKEN_HASH_SECRET (48 bytes hex = 96 chars)
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Also have your **Google Gemini API key** ready from Google AI Studio (`GEMINI_API_KEY`).

---

## 1. Provision Supabase Postgres (Mumbai)

1. Sign in to the [Supabase Dashboard](https://supabase.com/dashboard) and click **New project**.
2. Choose your organization and configure:
   - **Name:** `pr-review-copilot`
   - **Database Password:** click **Generate a password** and save it securely.
   - **Region:** select **South Asia (Mumbai) — `ap-south-1`**.
3. Click **Create new project** and wait for provisioning to finish.
4. Click **Connect** (top toolbar) -> **Connection String** (URI mode) and copy **two** Postgres URIs (replace `[YOUR-PASSWORD]` with your database password):
   - **Runtime URI (`DATABASE_URL`)** -> select **Transaction pooler** (port **`6543`**) and verify it ends with `?pgbouncer=true&sslmode=require`:
     ```text
     postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require
     ```
   - **Migration URI (`DIRECT_URL`)** -> select **Session pooler** (port **`5432`**, IPv4-compatible from Render) or **Direct connection** (port `5432` if your environment supports IPv6), and verify `?sslmode=require`:
     ```text
     postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require
     ```
     _(Why two URLs: `server/prisma/schema.prisma` sets `url = env("DATABASE_URL")` for runtime queries over PgBouncer and `directUrl = env("DIRECT_URL")` so `prisma migrate deploy` runs DDL outside PgBouncer transaction pooling.)_

### How Supabase Data API Access Is Blocked (RLS)

Supabase exposes every table in the `public` schema over its PostgREST API (`anon` and `authenticated` roles). Migration `0002_enable_rls` (`server/prisma/migrations/0002_enable_rls/migration.sql`) executes `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on **every** application table and `_prisma_migrations` with **zero RLS policies**:

- Any request hitting Supabase's Data API with an `anon` or `authenticated` key is **denied all access** by PostgreSQL RLS.
- Our backend connects via `DATABASE_URL` as the `postgres` owner role, which bypasses RLS for application queries while server routes enforce authentication and `user_id` ownership checks.
- CI runs `npm run check:rls` (`server/scripts/check-rls.ts`) after migrations and fails loudly if any `public` table lacks RLS or defines an accidental policy.

---

## 2. First Database Migration & RLS Check

If you run on a Render paid plan (`Starter` or higher), Render runs `npx prisma migrate deploy` automatically on every release via `Pre-Deploy Command`. Before the very first deploy (or whenever deploying on Render **Free** tier where Pre-Deploy Commands are unavailable), run the initial migration and RLS check from your local terminal against Supabase:

```bash
# PowerShell example (do not save secrets to shell history or files)
$env:DATABASE_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require"
$env:DIRECT_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require"

npx --workspace=server prisma migrate deploy
npm run check:rls
```

Expected output from `npm run check:rls`: confirms RLS is enabled with `0` policies on all `public` tables.

---

## 3. Deploy `/server` on Render (Web Service)

1. Push your repository to GitHub (confirm no `.env` file is committed; `gitleaks` protects the repo).
2. Sign in to the [Render Dashboard](https://dashboard.render.com) and click **New +** -> **Web Service** (or **New + -> Blueprint** to import `render.yaml`).
3. Connect your repository and apply these **exact Render settings**:

| Setting                | Value                                             | Notes                                                             |
| :--------------------- | :------------------------------------------------ | :---------------------------------------------------------------- |
| **Name**               | `pr-review-copilot-api`                           | Choose any service name                                           |
| **Region**             | **Singapore** _(closest Render region to Mumbai)_ | Minimizes latency to `ap-south-1` Supabase Postgres               |
| **Root Directory**     | `server`                                          | Uses `server/package.json` and `server/package-lock.json`         |
| **Runtime**            | `Node`                                            | Express TypeScript API                                            |
| **Build Command**      | `npm ci && npx prisma generate && npm run build`  | Installs devDeps via `NPM_CONFIG_PRODUCTION=false`                |
| **Pre-Deploy Command** | `npx prisma migrate deploy`                       | Applies pending Prisma migrations using `DIRECT_URL` _(Starter+)_ |
| **Start Command**      | `npm start`                                       | Runs `node dist/server.js`, binding to `0.0.0.0:process.env.PORT` |
| **Health Check Path**  | `/api/health`                                     | Returns `200` when Postgres responds, `503` if DB is unreachable  |

> **Proxy & Port Notes:** `server/src/app.ts` sets `app.set('trust proxy', 1)` so rate limiting and audit IP hashing read `X-Forwarded-For` from Render's reverse proxy, and `server/src/server.ts` binds directly to `process.env.PORT`.

4. Under **Environment Variables**, add secrets and runtime config strictly inside the **Render Dashboard** (reference `server/.env.example`):

| Key                     | Value                                                               | Secret? |
| :---------------------- | :------------------------------------------------------------------ | :------ |
| `NODE_ENV`              | `production`                                                        | No      |
| `NPM_CONFIG_PRODUCTION` | `false`                                                             | No      |
| `CLIENT_ORIGIN`         | `https://your-app.vercel.app` _(set real Vercel domain in Step 5)_  | No      |
| `COOKIE_SAME_SITE`      | `none`                                                              | No      |
| `COOKIE_SECURE`         | `true`                                                              | No      |
| `DATABASE_URL`          | Supabase Transaction Pooler URI (`port 6543`, `?pgbouncer=true...`) | **Yes** |
| `DIRECT_URL`            | Supabase Session Pooler / Direct URI (`port 5432`)                  | **Yes** |
| `GEMINI_API_KEY`        | Your Google Gemini API key                                          | **Yes** |
| `JWT_SECRET`            | 96-char hex secret from Section 0                                   | **Yes** |
| `ENCRYPTION_KEY`        | 64-char hex secret from Section 0                                   | **Yes** |
| `TOKEN_HASH_SECRET`     | 96-char hex secret from Section 0                                   | **Yes** |
| `LEGAL_CONTACT_EMAIL`   | Your real contact email for `/privacy`                              | No      |
| `DAILY_GEMINI_CALL_CAP` | `500`                                                               | No      |

5. Click **Create Web Service** (or **Deploy**). Wait until the service shows **Live** and copy your Render URL (e.g. `https://pr-review-copilot-api.onrender.com`).

---

## 4. Deploy `/client` on Vercel

1. Sign in to the [Vercel Dashboard](https://vercel.com/dashboard) and click **Add New...** -> **Project**.
2. Import the same GitHub repository and configure:
   - **Root Directory:** click **Edit**, select `client`, click **Continue**.
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Under **Environment Variables**, add **only**:
   - `VITE_API_BASE_URL` = `https://pr-review-copilot-api.onrender.com` _(your exact Render URL from Step 3, no trailing slash)_.
   - **Never** add `GEMINI_API_KEY`, `JWT_SECRET`, `ENCRYPTION_KEY`, `DATABASE_URL`, or `DIRECT_URL` to Vercel (`VITE_*` vars are public in the JS bundle).
4. Notice `client/vercel.json` serves only the React SPA (`/(.*) -> /index.html`) plus security headers (`connect-src 'self' https://*.onrender.com`); it does **not** proxy `/api/*` so SSE streams go directly to Render without proxy buffering.
5. Click **Deploy** and copy your exact Vercel production URL (e.g. `https://pr-review-copilot.vercel.app`).

---

## 5. Lock CORS, Cross-Domain Cookies, CSRF & SSE

1. In **Render Dashboard -> your Web Service -> Environment**, set:
   ```text
   CLIENT_ORIGIN=https://pr-review-copilot.vercel.app
   ```
   _(Exact HTTPS Vercel URL, no trailing slash.)_ Click **Save, rebuild, and deploy**.
2. **Why `SameSite=None; Secure; HttpOnly` + CSRF:**
   - Because Vercel (`*.vercel.app`) and Render (`*.onrender.com`) sit on different top-level sites on the Public Suffix List, browsers block `SameSite=Strict` and `SameSite=Lax` cookies on cross-origin `fetch(..., { credentials: 'include' })` and `EventSource(..., { withCredentials: true })` requests.
   - Setting `COOKIE_SAME_SITE=none` with `COOKIE_SECURE=true` and `HttpOnly` lets `pr_access` and `pr_refresh` cookies traverse Vercel -> Render over HTTPS while staying unreadable to JavaScript.
   - **CSRF protection remains active:** Express rejects any state-changing request whose `Origin` does not exactly match `CLIENT_ORIGIN` **and** validates the double-submit `pr_csrf` cookie against the `X-CSRF-Token` request header (`/api/auth/csrf`, `/login`, and `/refresh` return `csrfToken` in JSON for the cross-origin frontend cache).
   - _(Safari / Third-Party Cookie Caveat: Browsers with strict third-party cookie blocking enabled by default may reject cross-site cookies between `*.vercel.app` and `*.onrender.com`. To make auth cookies first-party everywhere, bind subdomains of a custom domain—e.g. `app.yourdomain.com` on Vercel and `api.yourdomain.com` on Render—and set `COOKIE_DOMAIN=.yourdomain.com`, `COOKIE_SAME_SITE=lax`, and `CLIENT_ORIGIN=https://app.yourdomain.com`.)_
3. **SSE Behind Render's Proxy:**
   - `GET /api/runs/:id/stream` sends `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, and `X-Accel-Buffering: no`, disables socket Nagle delay, flushes headers immediately, and emits `: ping\n\n` every **15 seconds** so Render's load balancer forwards trace frames in real time.

---

## 6. Smoke Test After First Deploy

1. **Database & Health Check (`200` when DB reachable, `503` if unreachable):**
   ```bash
   curl -i https://pr-review-copilot-api.onrender.com/api/health
   ```
   Confirm `HTTP/2 200`, JSON contains `"ok":true,"status":"ok","database":"connected"`, `strict-transport-security` and `content-security-policy` headers are present, and `x-powered-by` is absent.
2. **CORS & CSRF Lockdown:**
   ```bash
   curl -i -H "Origin: https://evil.example.com" https://pr-review-copilot-api.onrender.com/api/health
   curl -i -X POST -H "Origin: https://evil.example.com" https://pr-review-copilot-api.onrender.com/api/auth/logout
   ```
   Confirm `Access-Control-Allow-Origin` is **absent** on the `GET`, and the `POST` returns `403`.
3. **End-to-End Browser Check:**
   - Visit `https://pr-review-copilot.vercel.app/signup`, tick both consent checkboxes, sign up, and confirm DevTools -> Application -> Cookies shows `pr_access` and `pr_refresh` with `HttpOnly`, `Secure`, and `SameSite=None`.
   - Submit an uploaded code snippet (or public GitHub PR URL) on `/dashboard`.
   - Open `/runs/:id` and verify trace events stream live (`Plan -> Tool call -> Observation -> Final summary`) and Network -> EventStream receives `: ping` heartbeats.
   - Approve a finding, click **Post approved comments to GitHub**, and confirm the confirmation modal opens before anything writes to GitHub.
4. **Graceful Shutdown Check:**
   - Trigger **Manual Deploy -> Deploy latest commit** on Render and verify Logs show `Received SIGTERM; starting graceful shutdown...` without unhandled exceptions.

---

## 7. Rollback & Recovery

- **Backend Code Rollback (Render):** Render Dashboard -> your service -> **Events** -> click **Rollback to this deploy** on the previous healthy release.
- **Frontend Rollback (Vercel):** Vercel Dashboard -> project -> **Deployments** -> **... -> Instant Rollback**.
- **Failed Startup Env Validation:** Render logs print `Invalid environment configuration:` with the exact invalid variable name and keep the previous healthy container serving traffic.
- **Failed / Interrupted Migration:** Verify `DIRECT_URL` uses port `5432` (not `6543` PgBouncer). Inspect status with `npx --workspace=server prisma migrate status` using `DIRECT_URL`, mark/resolve if needed (`prisma migrate resolve`), or restore a point-in-time / daily backup in **Supabase Dashboard -> Database -> Backups**.
