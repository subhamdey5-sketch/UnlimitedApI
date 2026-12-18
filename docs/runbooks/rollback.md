# Rollback & Recovery Runbook

> Follow these steps whenever a deployment introduces errors, failed migrations, broken authentication, or `/api/health` returning `503`.

---

## 1. Roll Back Backend (Render)

1. Open [Render Dashboard](https://dashboard.render.com) -> `pr-review-copilot-api` -> **Events**.
2. Locate the last deployment marked **Live** / healthy before the regression.
3. Click **Rollback to this deploy** (note: if code rollback is blocked on your plan, revert the offending PR commit on `main` and let Render's `autoDeploy` re-deploy the prior commit).
4. Verify `/api/health` returns `200 OK` and logs show clean startup without `Invalid environment configuration:` errors.

---

## 2. Roll Back Frontend (Vercel)

1. Open [Vercel Dashboard](https://vercel.com/dashboard) -> your project -> **Deployments**.
2. Click the **`...`** menu on the previous working Production deployment.
3. Select **Instant Rollback**.
4. Hard-refresh the browser and verify `/login` and `/api/health` still work end-to-end.

---

## 3. Recover from a Failed Prisma Migration (Supabase)

Because `render.yaml` appends `&& npx prisma migrate deploy` to `buildCommand` on the Free tier, a broken migration fails the build and keeps the old Render service live (Wait: partial DDL inside a failed migration can still leave Postgres state dirty!).

1. Inspect migration status locally using **`DIRECT_URL`** (port `5432`, never `6543`):
   ```bash
   npx --workspace=server prisma migrate status
   ```
2. If a migration failed mid-way:
   - Fix the underlying issue or restore your pre-deploy backup (see [`backups.md`](./backups.md)).
   - Mark resolved/rolled-back state with Prisma:
     ```bash
     # If the failed migration changes were reverted / never took effect:
     npx --workspace=server prisma migrate resolve --rolled-back "<migration_folder_name>"
     # Or if you finished applying the migration manually:
     npx --workspace=server prisma migrate resolve --applied "<migration_folder_name>"
     ```
3. Verify RLS policies are still locked down:
   ```bash
   npm run check:rls
   ```

---

## 4. `/api/health` Returning `503` Recovery

- **Cause 1 — Supabase Free Tier Paused:** Open Supabase Dashboard and click **Restore project** ([`supabase.md`](./supabase.md#5-free-tier-inactivity-warning)).
- **Cause 2 — Bad `DATABASE_URL` or Password:** Confirm Render -> **Environment** has Supabase's **Transaction Pooler** URI (port `6543`, `?pgbouncer=true&sslmode=require`).
- **Cause 3 — Invalid Env Config at Boot:** Check Render Logs for `Invalid environment configuration:` listing the exact failing variable.

---

## 5. Post-Rollback Verification

Run the smoke script against your live Vercel URL (`VITE_API_URL=/api` proxying `/api/*`):

```bash
npm run smoke -- https://your-app.vercel.app
```

Confirm all checks (`GET /api/health` -> `200`, security headers, `401` without cookie, `400` signup without consent, `401 "Invalid email or password"` on invalid login) pass.
