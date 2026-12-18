import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/password.js';
import { hmacSha256 } from '../src/lib/crypto.js';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const hashSecret =
    process.env['TOKEN_HASH_SECRET'] ??
    process.env['JWT_SECRET'] ??
    'seed-dev-secret-change-in-production-32ch';
  const ipHash = hmacSha256('127.0.0.1', hashSecret);

  const aliceHash = await hashPassword('AliceStrongPass!2026');
  const bobHash = await hashPassword('BobStrongPass!2026');

  const alice = await prisma.user.upsert({
    where: { email: 'alice@example.com' },
    update: {},
    create: {
      email: 'alice@example.com',
      passwordHash: aliceHash,
      emailVerified: true,
      consents: {
        create: [
          {
            type: 'terms',
            version: '2026-12-18',
            ipHash,
            userAgent: 'seed-script',
          },
          {
            type: 'privacy',
            version: '2026-12-18',
            ipHash,
            userAgent: 'seed-script',
          },
        ],
      },
      auditLogs: {
        create: { action: 'account_signup' },
      },
    },
  });

  const bob = await prisma.user.upsert({
    where: { email: 'bob@example.com' },
    update: {},
    create: {
      email: 'bob@example.com',
      passwordHash: bobHash,
      emailVerified: true,
      consents: {
        create: [
          {
            type: 'terms',
            version: '2026-12-18',
            ipHash,
            userAgent: 'seed-script',
          },
          {
            type: 'privacy',
            version: '2026-12-18',
            ipHash,
            userAgent: 'seed-script',
          },
        ],
      },
      auditLogs: {
        create: { action: 'account_signup' },
      },
    },
  });

  const aliceRunCount = await prisma.reviewRun.count({ where: { userId: alice.id } });
  if (aliceRunCount === 0) {
    await prisma.reviewRun.create({
      data: {
        userId: alice.id,
        sourceType: 'github_pr',
        sourceRef: 'https://github.com/octocat/hello-world/pull/1',
        status: 'completed',
        runSteps: {
          create: [
            {
              seq: 1,
              kind: 'plan',
              payload: { summary: 'Inspect changed TypeScript files for auth bugs.' },
            },
            {
              seq: 2,
              kind: 'final',
              payload: { totalFindings: 1 },
            },
          ],
        },
        findings: {
          create: [
            {
              filePath: 'src/auth.ts',
              lineStart: 12,
              lineEnd: 18,
              severity: 'high',
              title: 'Missing ownership check on review lookup',
              explanation: 'Query filters by run id without checking user_id.',
              suggestedFix: 'Add userId to the Prisma where clause.',
              evidenceSnippet: 'prisma.reviewRun.findUnique({ where: { id } })',
              verified: true,
              status: 'pending',
            },
          ],
        },
      },
    });
  }

  const bobRunCount = await prisma.reviewRun.count({ where: { userId: bob.id } });
  if (bobRunCount === 0) {
    await prisma.reviewRun.create({
      data: {
        userId: bob.id,
        sourceType: 'upload',
        sourceRef: 'uploaded:app.ts',
        status: 'completed',
        runSteps: {
          create: [
            {
              seq: 1,
              kind: 'plan',
              payload: { summary: 'Review uploaded snippet for SQL injection.' },
            },
          ],
        },
        findings: {
          create: [
            {
              filePath: 'app.ts',
              lineStart: 5,
              lineEnd: 7,
              severity: 'medium',
              title: 'Unvalidated user input',
              explanation: 'Input is passed directly without Zod parsing.',
              suggestedFix: 'Validate request payload with Zod.',
              evidenceSnippet: 'const name = req.body.name;',
              verified: true,
              status: 'pending',
            },
          ],
        },
      },
    });
  }

  console.info('Seeded 2 isolated users:', { aliceId: alice.id, bobId: bob.id });
}

main()
  .catch((err: unknown) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
