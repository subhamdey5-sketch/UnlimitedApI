import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DbClient } from '../src/lib/prisma.js';
import { verifyPublicTablesRls, type PublicTableRlsRow } from '../src/lib/rls.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(testDir, '..');
const repoRoot = path.resolve(serverDir, '..');

function makeStubRlsDb(rows: PublicTableRlsRow[]): Pick<DbClient, '$queryRaw'> {
  return {
    $queryRaw: (() => Promise.resolve(rows)) as unknown as DbClient['$queryRaw'],
  };
}

describe('Postgres Row Level Security verification and migration invariants', () => {
  it('passes when all public tables have RLS enabled and zero policies', async () => {
    const db = makeStubRlsDb([
      { table_name: '_prisma_migrations', rls_enabled: true, policy_count: 0 },
      { table_name: 'users', rls_enabled: true, policy_count: 0 },
      { table_name: 'review_runs', rls_enabled: true, policy_count: 0 },
    ]);

    const result = await verifyPublicTablesRls(db);
    expect(result).toHaveLength(3);
  });

  it('fails loudly when public schema has no tables', async () => {
    const db = makeStubRlsDb([]);
    await expect(verifyPublicTablesRls(db)).rejects.toThrow(/no tables found/);
  });

  it('fails loudly when any public table lacks RLS', async () => {
    const db = makeStubRlsDb([
      { table_name: 'users', rls_enabled: true, policy_count: 0 },
      { table_name: 'github_credentials', rls_enabled: false, policy_count: 0 },
      { table_name: 'audit_logs', rls_enabled: false, policy_count: 0 },
    ]);

    await expect(verifyPublicTablesRls(db)).rejects.toThrow(
      /lack Row Level Security: github_credentials, audit_logs/,
    );
  });

  it('fails loudly when any public table defines an RLS policy', async () => {
    const db = makeStubRlsDb([
      { table_name: 'users', rls_enabled: true, policy_count: 1 },
      { table_name: 'findings', rls_enabled: true, policy_count: 0 },
    ]);

    await expect(verifyPublicTablesRls(db)).rejects.toThrow(
      /expected NO policies on public tables, found policies on: users/,
    );
  });

  it('verifies schema.prisma, 0002_enable_rls migration, and zero forbidden deps', async () => {
    const schema = await readFile(path.join(serverDir, 'prisma', 'schema.prisma'), 'utf8');
    expect(schema).toContain('url       = env("DATABASE_URL")');
    expect(schema).toContain('directUrl = env("DIRECT_URL")');

    const tableNames = [...schema.matchAll(/@@map\("([^"]+)"\)/g)].flatMap((m) =>
      m[1] ? [m[1]] : [],
    );
    expect(tableNames.length).toBeGreaterThanOrEqual(9);

    const initSql = await readFile(
      path.join(serverDir, 'prisma', 'migrations', '0001_init', 'migration.sql'),
      'utf8',
    );
    expect(initSql.charCodeAt(0)).not.toBe(0xfeff);
    expect(initSql).not.toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(initSql).not.toMatch(/CREATE POLICY/i);

    const rlsSql = await readFile(
      path.join(serverDir, 'prisma', 'migrations', '0002_enable_rls', 'migration.sql'),
      'utf8',
    );
    expect(rlsSql.charCodeAt(0)).not.toBe(0xfeff);
    expect(rlsSql).not.toMatch(/CREATE POLICY/i);
    expect(rlsSql).toContain(
      'ALTER TABLE IF EXISTS "public"."_prisma_migrations" ENABLE ROW LEVEL SECURITY;',
    );

    const ctoSql = await readFile(
      path.join(serverDir, 'prisma', 'migrations', '0003_add_cto_workspace', 'migration.sql'),
      'utf8',
    );
    expect(ctoSql.charCodeAt(0)).not.toBe(0xfeff);
    expect(ctoSql).not.toMatch(/CREATE POLICY/i);

    const combinedRlsSql = `${rlsSql}\n${ctoSql}`;
    for (const table of tableNames) {
      expect(combinedRlsSql).toContain(
        `ALTER TABLE "public"."${table}" ENABLE ROW LEVEL SECURITY;`,
      );
    }
    expect(ctoSql).toContain('ALTER TABLE "public"."cto_sessions" ENABLE ROW LEVEL SECURITY;');
    expect(ctoSql).toContain('ALTER TABLE "public"."cto_messages" ENABLE ROW LEVEL SECURITY;');
    expect(ctoSql).toContain('ALTER TABLE "public"."cto_workstreams" ENABLE ROW LEVEL SECURITY;');

    const rootPkg = await readFile(path.join(repoRoot, 'package.json'), 'utf8');
    const serverPkg = await readFile(path.join(serverDir, 'package.json'), 'utf8');
    const clientPkg = await readFile(path.join(repoRoot, 'client', 'package.json'), 'utf8');
    expect(rootPkg).not.toContain('@supabase/supabase-js');
    expect(serverPkg).not.toContain('@supabase/supabase-js');
    expect(clientPkg).not.toContain('@supabase/supabase-js');
  });
});
