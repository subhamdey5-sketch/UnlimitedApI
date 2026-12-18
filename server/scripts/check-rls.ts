import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { verifyPublicTablesRls } from '../src/lib/rls.js';

async function main(): Promise<void> {
  const url = process.env['DIRECT_URL'] ?? process.env['DATABASE_URL'];
  if (!url) {
    throw new Error('DIRECT_URL or DATABASE_URL must be set to verify Postgres RLS.');
  }

  const prisma = new PrismaClient({
    datasources: {
      db: { url },
    },
  });

  try {
    await prisma.$connect();
    const tables = await verifyPublicTablesRls(prisma);
    console.info(
      `RLS verified on ${String(tables.length)} public table(s) (all enabled, 0 policies):`,
      tables.map((t) => t.table_name).join(', '),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'RLS verification failed');
  process.exit(1);
});
