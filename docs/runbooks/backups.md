# Database Backups & Restore Runbook

> **Database:** Supabase Postgres (`ap-south-1` Mumbai).  
> **Never** commit database dump files (`*.dump`, `*.sql`, `*.sqlite`, `*.db`) to Git.

---

## 1. Automated Retention vs. Platform Backups

- **Supabase Platform Backups:** Paid Pro plans include scheduled daily backups (and optional Point-in-Time Recovery). **Free tier projects do NOT guarantee downloadable automated daily backups.**
- **Application Data Retention:** Backend retention cleanup purges `review_runs` (along with cascading `run_steps` and `findings`) older than **30 days** (`RUN_RETENTION_DAYS = 30` in `server/src/services/account.service.ts`). Users can also export their own data via `GET /api/account/export` or permanently delete their account via `DELETE /api/account`.

---

## 2. When to Take a Manual Backup

Take a manual `pg_dump` snapshot:

- Before applying any new Prisma schema migration in production (`npm run db:deploy`).
- Before deleting users or running maintenance queries manually in Supabase SQL Editor.
- Weekly while running on a Supabase Free tier project.

---

## 3. Taking a Manual `pg_dump` Backup

Always connect using **`DIRECT_URL`** (port **`5432`** Session Pooler or Direct connection — **never** Transaction Pooler port `6543`).

### Custom-Format Dump (Recommended — Compressed & Selective Restore)

```bash
# Requires PostgreSQL client tools (pg_dump) installed locally
pg_dump "$DIRECT_URL" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="backup-$(date +%Y%m%d-%H%M%S).dump"
```

### Plain-SQL Dump

```bash
pg_dump "$DIRECT_URL" \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="backup-$(date +%Y%m%d-%H%M%S).sql"
```

Store backup files outside the repository directory in encrypted storage (note `.gitignore` excludes `*.sqlite` / `*.db` and `tmp/`, and never stage `.dump` or `.sql` exports).

---

## 4. Restoring from Backup

1. **Test on a fresh scratch database first** whenever possible so you do not overwrite live records with a broken dump.
2. Restore custom-format dump using `pg_restore` against `DIRECT_URL`:
   ```bash
   pg_restore --dbname="$DIRECT_URL" --clean --if-exists --no-owner --no-privileges backup-YYYYMMDD-HHMMSS.dump
   ```
3. Or restore plain SQL using `psql`:
   ```bash
   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f backup-YYYYMMDD-HHMMSS.sql
   ```
4. Re-verify Row Level Security and Prisma schema sync immediately after restore:
   ```bash
   npm run check:rls
   npx --workspace=server prisma migrate status
   ```
