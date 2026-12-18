import type { Server } from 'node:http';
import { CtoStreamManager } from './agent/ctoRunnerService.js';
import { RunStreamManager } from './agent/runnerService.js';
import { createApp } from './app.js';
import { parseEnv } from './config/env.js';
import { getPrismaClient, type DbClient } from './lib/prisma.js';
import { purgeExpiredRuns } from './services/account.service.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface GracefulShutdownDeps {
  server: Pick<Server, 'close'> & { closeIdleConnections?: () => void };
  db: Pick<DbClient, '$disconnect'>;
  streamManager: RunStreamManager;
  ctoStreamManager?: CtoStreamManager;
  retentionTimer?: NodeJS.Timeout;
  timeoutMs?: number;
  onExit?: (code: number) => void;
}

/**
 * Builds an idempotent graceful shutdown handler that drains HTTP connections,
 * closes live SSE streams, stops background timers, and disconnects Prisma.
 */
export function createGracefulShutdown({
  server,
  db,
  streamManager,
  ctoStreamManager,
  retentionTimer,
  timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  onExit = (code: number) => {
    process.exit(code);
  },
}: GracefulShutdownDeps): (signal: string, initialExitCode?: number) => Promise<void> {
  let shuttingDown = false;

  return async (signal: string, initialExitCode = 0): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.info(`Received ${signal}; starting graceful shutdown...`);

    if (retentionTimer) {
      clearInterval(retentionTimer);
    }

    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out; forcing exit.');
      onExit(1);
    }, timeoutMs);
    forceTimer.unref();

    streamManager.closeAll();
    ctoStreamManager?.closeAll();
    server.closeIdleConnections?.();

    let exitCode = initialExitCode;
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    } catch (err) {
      exitCode = 1;
      console.error(
        'Error closing HTTP server:',
        err instanceof Error ? err.message : 'Unknown error',
      );
    }

    try {
      await db.$disconnect();
    } catch (err) {
      exitCode = 1;
      console.error(
        'Error disconnecting Prisma:',
        err instanceof Error ? err.message : 'Unknown error',
      );
    }

    clearTimeout(forceTimer);
    onExit(exitCode);
  };
}

/**
 * Validates env at startup, boots Express, schedules nightly cleanup, and wires shutdown signals.
 */
export function startServer(): void {
  const env = parseEnv(process.env);
  const db = getPrismaClient();
  const streamManager = new RunStreamManager();
  const ctoStreamManager = new CtoStreamManager();
  const app = createApp({ env, db, streamManager, ctoStreamManager });

  const retentionTimer = setInterval(() => {
    void purgeExpiredRuns(db).catch((err: unknown) => {
      console.error('Nightly run cleanup failed:', err instanceof Error ? err.message : 'Unknown');
    });
  }, ONE_DAY_MS);
  retentionTimer.unref();

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    console.info(`Server listening on 0.0.0.0:${String(env.PORT)} (${env.NODE_ENV})`);
  });

  const shutdown = createGracefulShutdown({
    server,
    db,
    streamManager,
    ctoStreamManager,
    retentionTimer,
  });

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.once('unhandledRejection', (reason) => {
    console.error(
      'Unhandled promise rejection:',
      reason instanceof Error ? reason.message : 'Unknown reason',
    );
    void shutdown('unhandledRejection', 1);
  });
  process.once('uncaughtException', (err) => {
    console.error('Uncaught exception:', err.message);
    void shutdown('uncaughtException', 1);
  });
}
