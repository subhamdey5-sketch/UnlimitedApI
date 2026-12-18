# First-Deploy Runbook: PR Review Copilot

> **Deployment Order:** **1. Supabase Postgres (Mumbai)** -> **2. Render (`/server`)** -> **3. Vercel (`/client`)** -> **4. Update `CLIENT_ORIGIN` on Render** -> **5. Smoke Test** -> **6. Rollback** (if needed).  
> Do **not** auto-deploy from scripts or put real secrets in repo files—click through each dashboard manually.

Related runbooks:

- [`supabase.md`](./supabase.md) — Mumbai setup, pooled vs. direct URIs, IPv6 workaround, free-tier pause warning
- [`backups.md`](./backups.md) — Taking and restoring `pg_dump` snapshots
- [`rollback.md`](./rollback.md) — Reverting Render, Vercel, or failed migrations

---

## 0. Generate Secrets Locally (Run Once)

Generate cryptographically random secrets locally (keep them only in a password manager until pasting into Render):

```bash
# JWT_SECRET (>= 32 chars) & TOKEN_HASH_SECRET (>= 32 chars) & ENCRYPTION_KEY (64 hex chars = 32 bytes)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Run it three times so `JWT_SECRET`, `ENCRYPTION_KEY`, and `TOKEN_HASH_SECRET` each have unique values. Keep your `GEMINI_API_KEY` from Google AI Studio ready.

Before deploying, validate a staging/local env config without printing secrets using:

```bash
npm run check:env
```

---

## 1. Provision Database: Supabase Postgres (`ap-south-1` Mumbai)

Follow [`supabase.md`](./supabase.md) completely:

1. Create project `pr-review-copilot` in **South Asia (Mumbai) — `ap-south-1`**.
2. Copy **Transaction pooler** (`port 6543`, `?pgbouncer=true&sslmode=require`) -> `DATABASE_URL`.
3. Copy **Session pooler** (`port 5432`, `?sslmode=require`) -> `DIRECT_URL` (IPv4-compatible for Render Free tier).
4. Note: Migration `0002_enable_rls` locks every `public` table with RLS enabled and zero policies (blocks Supabase Data APIs while Prisma works normally).

---

## 2. Deploy Backend: Render Web Service (`/server`)

`render.yaml` configures **Render Free tier** (`plan: free`) with `autoDeploy: true` on `main`.

> **Why `buildCommand` runs `npx prisma migrate deploy`:** Render Free tier does not support `preDeployCommand`, so [`render.yaml`](../../render.yaml) appends `&& npx prisma migrate deploy` to `buildCommand`. If you upgrade to Render `Starter` or higher later, you can move `npx prisma migrate deploy` into `preDeployCommand`.

1. Push your `main` branch to GitHub.
2. In [Render Dashboard](https://dashboard.render.com), click **New + -> Web Service** (or **New + -> Blueprint** to import `render.yaml`).
3. Configure exact settings:

| Setting                  | Value                                                                         |
| :----------------------- | :---------------------------------------------------------------------------- |
| **Runtime**              | `Node`                                                                        |
| **Plan**                 | `Free`                                                                        |
| **Root Directory**       | `server`                                                                      |
| **Branch / Auto-Deploy** | `main` (`autoDeploy: true`)                                                   |
| **Build Command**        | `npm ci && npx prisma generate && npm run build && npx prisma migrate deploy` |
| **Start Command**        | `npm start`                                                                   |
| **Health Check Path**    | `/api/health`                                                                 |

4. Under **Environment Variables**, enter the server values from the [Environment Variable Matrix](#6-environment-variable-matrix) (`sync: false` secrets must be pasted only in Render Dashboard -> Environment). Initially set `CLIENT_ORIGIN` to a temporary `https://placeholder.vercel.app` until Step 3 gives your real URL.
5. Click **Create Web Service**. Render builds, applies migrations via `DIRECT_URL`, boots on `process.env.PORT` with `app.set('trust proxy', 1)`, and probes `/api/health`.
6. Copy your Render URL (e.g. `https://pr-review-copilot-api.onrender.com`). Confirm `/api/health` returns `200 OK` (`database: "connected"`).

---

## 3. Configure & Deploy Frontend: Vercel (`/client`)

[`client/vercel.json`](../../client/vercel.json) proxies `/api/(.*)` to Render **and** falls back `/(.*)` to `/index.html`, so browsers stay on **one origin** and login cookies remain **first-party** (`HttpOnly; Secure; SameSite=Strict`):

1. Open [`client/vercel.json`](../../client/vercel.json) and replace **`REPLACE_WITH_RENDER_URL`** on line 6 with your exact Render hostname (no protocol prefix inside the template beyond `https://`, no trailing slash):
   ```json
   {
     "source": "/api/(.*)",
     "destination": "https://pr-review-copilot-api.onrender.com/api/$1"
   }
   ```
   Commit and push to `main`.
2. In [Vercel Dashboard](https://vercel.com/dashboard), click **Add New... -> Project** -> import your GitHub repo.
3. Configure:
   - **Root Directory:** `client`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Under **Environment Variables**, set **only**:
   - `VITE_API_URL` = `/api`
   - **Never** add any secret (`GEMINI_API_KEY`, `JWT_SECRET`, `ENCRYPTION_KEY`, `DATABASE_URL`, `DIRECT_URL`) to Vercel.
5. Click **Deploy** and copy your production Vercel URL (e.g. `https://pr-review-copilot.vercel.app`).

---

## 4. Update `CLIENT_ORIGIN` on Render

1. Return to **Render Dashboard -> `pr-review-copilot-api` -> Environment**.
2. Update `CLIENT_ORIGIN` to your exact Vercel HTTPS origin (no trailing slash):
   ```text
   https://pr-review-copilot.vercel.app
   ```
3. Click **Save, rebuild, and deploy**.
4. Confirm in browser `/runs/:id`: if Vercel's proxy buffers SSE, the frontend automatically falls back to polling `GET /api/runs/:id/steps?after=<seq>` every `1.5s` so trace updates never stall.

---

## 5. Smoke Test & Verification

Run the automated smoke script against your live Vercel domain:

```bash
npm run smoke -- https://pr-review-copilot.vercel.app
```

This verifies:

- `GET /api/health` returns `200 OK`
- Helmet/Vercel security headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, no `X-Powered-By`) are present
- Protected `GET /api/runs` returns `401` without a cookie
- `POST /api/auth/signup` rejects requests missing Terms/Privacy consent with `400`
- `POST /api/auth/login` with invalid credentials returns `401` with `"Invalid email or password"`

Also verify `curl -i -H "Origin: https://evil.example.com" https://<your-render-url>/api/health` omits `Access-Control-Allow-Origin`.

---

## 6. Environment Variable Matrix

| Variable                | Where Set                                | Secret? | Notes / Format                                                                   |
| :---------------------- | :--------------------------------------- | :-----: | :------------------------------------------------------------------------------- |
| `NODE_ENV`              | Local (`server/.env`) & Render           |   No    | `development` locally, `production` on Render                                    |
| `PORT`                  | Local (`4000`) & Render (`auto`)         |   No    | Injected by Render; server binds to `0.0.0.0:PORT`                               |
| `CLIENT_ORIGIN`         | Local (`http://localhost:5173`) & Render |   No    | Exact Vercel HTTPS URL (`https://...`), no trailing slash                        |
| `COOKIE_SAME_SITE`      | Local (`strict`) & Render (`strict`)     |   No    | `strict` works behind Vercel `/api/(.*)` rewrite (first-party)                   |
| `COOKIE_SECURE`         | Local (`false`) & Render (`true`)        |   No    | Must be `true` in production HTTPS                                               |
| `COOKIE_DOMAIN`         | Optional (Local / Render)                |   No    | Leave unset unless sharing custom subdomains (`.yourdomain.com`)                 |
| `DATABASE_URL`          | Local & Render                           | **Yes** | Supabase Transaction Pooler URI (port `6543`, `?pgbouncer=true&sslmode=require`) |
| `DIRECT_URL`            | Local & Render                           | **Yes** | Supabase Session Pooler / Direct URI (port `5432`, `?sslmode=require`)           |
| `GEMINI_API_KEY`        | Local & Render                           | **Yes** | Google AI Studio key used only on backend by `@google/adk`                       |
| `GEMINI_MODEL`          | Local & Render                           |   No    | Gemini model name on backend (default `gemini-2.5-flash`)                        |
| `JWT_SECRET`            | Local & Render                           | **Yes** | Random secret >= 32 chars (64 hex chars recommended)                             |
| `ENCRYPTION_KEY`        | Local & Render                           | **Yes** | Exactly 64 hex chars (32 bytes) for AES-256-GCM PAT storage                      |
| `TOKEN_HASH_SECRET`     | Local & Render                           | **Yes** | Random HMAC secret >= 32 chars for IPs & single-use tokens                       |
| `LEGAL_CONTACT_EMAIL`   | Local & Render                           |   No    | Public contact address shown on `/privacy`                                       |
| `DAILY_GEMINI_CALL_CAP` | Local & Render                           |   No    | Global daily LLM call cap (default `500`)                                        |
| `NPM_CONFIG_PRODUCTION` | Render                                   |   No    | Set `"false"` so `typescript` and `prisma` install during build                  |
| `VITE_API_URL`          | Local (`client/.env.local`) & Vercel     |   No    | Default `/api` (public only — never put secrets in `VITE_*`)                     |

---

## 7. Rollback

If anything fails post-deploy, follow [`rollback.md`](./rollback.md) immediately.
