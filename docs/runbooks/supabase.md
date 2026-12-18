# Supabase Postgres Runbook

> **Database Architecture:** Plain PostgreSQL on Supabase connected strictly through **Prisma ORM** (`DATABASE_URL` + `DIRECT_URL`).  
> We do **not** use `@supabase/supabase-js`, Supabase Auth, or Supabase Storage anywhere in this repository.

---

## 1. Create the Supabase Project (Mumbai Region)

1. Sign in to the [Supabase Dashboard](https://supabase.com/dashboard) and click **New project**.
2. Choose your organization and enter:
   - **Name:** `pr-review-copilot`
   - **Database Password:** click **Generate a password** and save it in your password manager (never commit it).
   - **Region:** **South Asia (Mumbai) — `ap-south-1`**.
3. Click **Create new project** and wait for provisioning to finish.

---

## 2. Find Pooled & Direct Connection Strings

1. In your Supabase project, click **Connect** (top bar) and switch to **URI** format.
2. Copy **two** URIs and replace `[YOUR-PASSWORD]` with your saved database password (note: URL-encode any special characters in the password):

| Env Var        | Supabase Tab / Mode                         |  Port  | Purpose                                                                   |
| :------------- | :------------------------------------------ | :----: | :------------------------------------------------------------------------ |
| `DATABASE_URL` | **Transaction pooler**                      | `6543` | Runtime backend queries via PgBouncer (`?pgbouncer=true&sslmode=require`) |
| `DIRECT_URL`   | **Session pooler** or **Direct connection** | `5432` | Prisma schema migrations (`prisma migrate deploy`) and `check:rls`        |

Example formats:

```text
DATABASE_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require"
DIRECT_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require"
```

### IPv6-Only Direct Host Workaround

On Supabase, the non-pooled direct hostname (`db.<project-ref>.supabase.co:5432`) resolves to **IPv6 only** unless the paid IPv4 add-on is enabled. Render Free Web Services and many local ISPs use IPv4 egress and will fail to connect (`ENETUNREACH` / `P1001`).

- **Fix:** Copy the **Session pooler** URI (port **`5432`**, hostname `aws-0-ap-south-1.pooler.supabase.com`) for `DIRECT_URL`. The Session Pooler listens on IPv4 while supporting full session-level DDL required by Prisma migrations.

---

## 3. Run the First Migration & Verify Row Level Security (RLS)

In `server/prisma/schema.prisma`, `datasource db` sets `url = env("DATABASE_URL")` and `directUrl = env("DIRECT_URL")`.

Migration `0002_enable_rls` executes `ALTER TABLE "public"."..." ENABLE ROW LEVEL SECURITY;` on every application table and `_prisma_migrations` with **zero RLS policies**. Because Supabase exposes `public` tables over its PostgREST API (`anon`/`authenticated` roles), zero policies means default-deny on public Data APIs while Prisma (`postgres` owner role) connects from Express normally.

Run the first migration and RLS check from your terminal (without saving secrets to git or `.env.example`):

```powershell
# PowerShell example
$env:DATABASE_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require"
$env:DIRECT_URL="postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require"

npm run db:deploy
npm run check:rls
```

Confirm `npm run check:rls` reports RLS enabled (`0` policies) across all `public` tables.

---

## 4. Take & Restore a `pg_dump` Backup

Use **`DIRECT_URL`** (port `5432`, never PgBouncer port `6543`) whenever running `pg_dump` or `pg_restore`. See [`backups.md`](./backups.md) for full safety rules.

### Take Backup

```bash
pg_dump "$DIRECT_URL" --format=custom --no-owner --no-privileges --file=pr-copilot-backup.dump
```

### Restore Backup

```bash
# Always inspect or test against a non-production/staging database first
pg_restore --dbname="$DIRECT_URL" --clean --if-exists --no-owner --no-privileges pr-copilot-backup.dump
```

---

## 5. Free-Tier Inactivity Warning

> **Important:** Supabase **Free** tier projects **pause automatically after 7 consecutive days of database inactivity**. While paused, `/api/health` fails closed with HTTP **`503`** (`database: "unreachable"`).
>
> - To resume: open **Supabase Dashboard -> Project Overview -> Restore project** (takes 1–2 minutes).
> - Never store unbacked-up critical data in a Free project without periodic off-site `pg_dump` snapshots.
