import type { DbClient } from './prisma.js';

export interface PublicTableRlsRow {
  table_name: string;
  rls_enabled: boolean;
  policy_count: number;
}

/**
 * Verifies that every table in Postgres `public` schema has Row Level Security enabled
 * and defines zero permissive policies (default-deny for Supabase public REST API).
 * Throws an Error listing any offending tables so CI/release checks fail loudly.
 */
export async function verifyPublicTablesRls(
  db: Pick<DbClient, '$queryRaw'>,
): Promise<PublicTableRlsRow[]> {
  const rows = await db.$queryRaw<PublicTableRlsRow[]>`
    SELECT
      c.relname AS table_name,
      c.relrowsecurity AS rls_enabled,
      (SELECT COUNT(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
    ORDER BY c.relname;
  `;

  if (rows.length === 0) {
    throw new Error('RLS check failed: no tables found in the "public" schema.');
  }

  const missingRls = rows.filter((row) => !row.rls_enabled).map((row) => row.table_name);
  if (missingRls.length > 0) {
    throw new Error(
      `RLS check failed: the following public tables lack Row Level Security: ${missingRls.join(', ')}`,
    );
  }

  const withPolicies = rows.filter((row) => row.policy_count > 0).map((row) => row.table_name);
  if (withPolicies.length > 0) {
    throw new Error(
      `RLS check failed: expected NO policies on public tables, found policies on: ${withPolicies.join(', ')}`,
    );
  }

  return rows;
}
