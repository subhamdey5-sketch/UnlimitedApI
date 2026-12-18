import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import type { DbClient } from '../lib/prisma.js';
import { asyncHandler } from '../middleware/error.middleware.js';

const HEALTH_DB_TIMEOUT_MS = 3000;

async function checkDatabaseConnectivity(db: Pick<DbClient, '$queryRaw'>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Database health check timed out'));
      }, HEALTH_DB_TIMEOUT_MS);
      timer.unref();
    });

    await Promise.race([db.$queryRaw`SELECT 1`, timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export function createHealthRouter(env: AppEnv, db: Pick<DbClient, '$queryRaw'>): Router {
  const router = Router();

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const reachable = await checkDatabaseConnectivity(db);
      if (!reachable) {
        res.status(503).json({
          ok: false,
          status: 'unavailable',
          database: 'unreachable',
          service: 'pr-review-copilot-api',
          env: env.NODE_ENV,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      res.status(200).json({
        ok: true,
        status: 'ok',
        database: 'connected',
        service: 'pr-review-copilot-api',
        env: env.NODE_ENV,
        timestamp: new Date().toISOString(),
      });
    }),
  );

  return router;
}
