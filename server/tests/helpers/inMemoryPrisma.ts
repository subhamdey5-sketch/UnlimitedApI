import crypto from 'node:crypto';
import type { DbClient } from '../../src/lib/prisma.js';

export interface MemUser {
  id: string;
  email: string;
  passwordHash: string;
  failedLogins: number;
  lockedUntil: Date | null;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemConsent {
  id: string;
  userId: string;
  type: 'terms' | 'privacy' | 'cookies_essential';
  version: string;
  grantedAt: Date;
  ipHash: string;
  userAgent: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemCredential {
  id: string;
  userId: string;
  encryptedToken: string;
  iv: string;
  authTag: string;
  scopes: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemRun {
  id: string;
  userId: string;
  sourceType: string;
  sourceRef: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemRunStep {
  id: string;
  runId: string;
  seq: number;
  kind: 'plan' | 'tool_call' | 'observation' | 'error' | 'final';
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemFinding {
  id: string;
  runId: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  severity: string;
  title: string;
  explanation: string;
  suggestedFix: string | null;
  evidenceSnippet: string;
  verified: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'posted';
  createdAt: Date;
  updatedAt: Date;
}

export interface MemAuditLog {
  id: string;
  userId: string;
  action: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemRefreshToken {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemVerificationToken {
  id: string;
  userId: string;
  purpose: 'email_verification' | 'password_reset';
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type MemCtoWorkstreamCategory =
  'frontend' | 'backend' | 'database' | 'api_keys' | 'testing' | 'deployment_versioning' | 'bugs';

export type MemCtoWorkstreamStatus = 'pending' | 'approved' | 'rejected' | 'done';
export type MemCtoMessageRole = 'user' | 'cto' | 'trace';

export interface MemCtoSession {
  id: string;
  userId: string;
  title: string;
  goalPrompt: string;
  sourceType: string;
  sourceRef: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemCtoMessage {
  id: string;
  sessionId: string;
  seq: number;
  role: MemCtoMessageRole;
  content: string;
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemCtoWorkstream {
  id: string;
  sessionId: string;
  category: MemCtoWorkstreamCategory;
  title: string;
  summary: string;
  tasks: unknown;
  dependencies: unknown;
  risks: unknown;
  status: MemCtoWorkstreamStatus;
  createdAt: Date;
  updatedAt: Date;
}

function projectFields(
  row: Record<string, unknown>,
  select?: Record<string, boolean>,
): Record<string, unknown> {
  if (!select) {
    return { ...row };
  }
  const out: Record<string, unknown> = {};
  for (const [k, include] of Object.entries(select)) {
    if (include) {
      out[k] = row[k];
    }
  }
  return out;
}

/**
 * In-memory relational store implementing the PrismaClient subset used by auth, account, and review services.
 */
export class InMemoryDatabase {
  healthy = true;
  users: MemUser[] = [];
  consents: MemConsent[] = [];
  githubCredentials: MemCredential[] = [];
  reviewRuns: MemRun[] = [];
  runSteps: MemRunStep[] = [];
  findings: MemFinding[] = [];
  auditLogs: MemAuditLog[] = [];
  refreshTokens: MemRefreshToken[] = [];
  verificationTokens: MemVerificationToken[] = [];
  ctoSessions: MemCtoSession[] = [];
  ctoMessages: MemCtoMessage[] = [];
  ctoWorkstreams: MemCtoWorkstream[] = [];

  asPrisma(): DbClient {
    const client = {
      user: {
        findUnique: ({
          where,
          select,
        }: {
          where: { id?: string; email?: string };
          select?: Record<string, boolean>;
        }) => {
          const found = this.users.find(
            (u) =>
              (where.id !== undefined && u.id === where.id) ||
              (where.email !== undefined && u.email === where.email),
          );
          return Promise.resolve(found ? projectFields({ ...found }, select) : null);
        },
        create: ({
          data,
        }: {
          data: Omit<MemUser, 'id' | 'failedLogins' | 'lockedUntil' | 'createdAt' | 'updatedAt'> &
            Partial<MemUser>;
        }) => {
          const now = new Date();
          const created: MemUser = {
            id: typeof data.id === 'string' ? data.id : crypto.randomUUID(),
            email: data.email,
            passwordHash: data.passwordHash,
            failedLogins: data.failedLogins ?? 0,
            lockedUntil: data.lockedUntil ?? null,
            emailVerified: data.emailVerified,
            createdAt: now,
            updatedAt: now,
          };
          this.users.push(created);
          return Promise.resolve({ ...created });
        },
        update: ({ where, data }: { where: { id: string }; data: Partial<MemUser> }) => {
          const idx = this.users.findIndex((u) => u.id === where.id);
          const existing = this.users[idx];
          if (!existing) {
            throw new Error('User not found');
          }
          const updated: MemUser = {
            ...existing,
            ...data,
            updatedAt: new Date(),
          };
          this.users[idx] = updated;
          return Promise.resolve({ ...updated });
        },
        delete: ({ where }: { where: { id: string } }) => {
          const idx = this.users.findIndex((u) => u.id === where.id);
          const existing = this.users[idx];
          if (!existing) {
            throw new Error('User not found');
          }
          this.users.splice(idx, 1);
          return Promise.resolve({ ...existing });
        },
      },

      consent: {
        create: ({
          data,
        }: {
          data: Omit<MemConsent, 'id' | 'grantedAt' | 'createdAt' | 'updatedAt'>;
        }) => {
          const now = new Date();
          const created: MemConsent = {
            ...data,
            id: crypto.randomUUID(),
            grantedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.consents.push(created);
          return Promise.resolve({ ...created });
        },
        createMany: ({
          data,
        }: {
          data: Array<Omit<MemConsent, 'id' | 'grantedAt' | 'createdAt' | 'updatedAt'>>;
        }) => {
          const now = new Date();
          for (const item of data) {
            this.consents.push({
              ...item,
              id: crypto.randomUUID(),
              grantedAt: now,
              createdAt: now,
              updatedAt: now,
            });
          }
          return Promise.resolve({ count: data.length });
        },
        findMany: ({
          where,
          select,
        }: {
          where: { userId: string };
          select?: Record<string, boolean>;
        }) => {
          const rows = this.consents
            .filter((c) => c.userId === where.userId)
            .map((c) => projectFields({ ...c }, select));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { userId: string } }) => {
          const before = this.consents.length;
          this.consents = this.consents.filter((c) => c.userId !== where.userId);
          return Promise.resolve({ count: before - this.consents.length });
        },
      },

      githubCredential: {
        create: ({
          data,
          select,
        }: {
          data: {
            userId: string;
            encryptedToken: string;
            iv: string;
            authTag: string;
            scopes: string;
          };
          select?: Record<string, boolean>;
        }) => {
          const now = new Date();
          const created: MemCredential = {
            ...data,
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
          };
          this.githubCredentials.push(created);
          return Promise.resolve(projectFields({ ...created }, select));
        },
        findMany: ({
          where,
          select,
        }: {
          where: { userId: string };
          select?: Record<string, boolean>;
        }) => {
          const rows = this.githubCredentials
            .filter((g) => g.userId === where.userId)
            .map((g) => projectFields({ ...g }, select));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { userId: string } }) => {
          const before = this.githubCredentials.length;
          this.githubCredentials = this.githubCredentials.filter((g) => g.userId !== where.userId);
          return Promise.resolve({ count: before - this.githubCredentials.length });
        },
      },

      reviewRun: {
        create: ({
          data,
        }: {
          data: { userId: string; sourceType: string; sourceRef: string; status: string };
        }) => {
          const now = new Date();
          const created: MemRun = {
            id: crypto.randomUUID(),
            userId: data.userId,
            sourceType: data.sourceType,
            sourceRef: data.sourceRef,
            status: data.status,
            createdAt: now,
            updatedAt: now,
          };
          this.reviewRuns.push(created);
          return Promise.resolve({ ...created });
        },
        updateMany: ({
          where,
          data,
        }: {
          where: { id?: string; userId?: string };
          data: Partial<MemRun>;
        }) => {
          let count = 0;
          this.reviewRuns = this.reviewRuns.map((r) => {
            if (where.id !== undefined && r.id !== where.id) return r;
            if (where.userId !== undefined && r.userId !== where.userId) return r;
            count += 1;
            return { ...r, ...data, updatedAt: new Date() };
          });
          return Promise.resolve({ count });
        },
        findMany: ({
          where,
          select,
          include,
          cursor,
          skip,
          take,
        }: {
          where: { userId?: string; createdAt?: { lt: Date } };
          select?: Record<string, boolean>;
          include?: { runSteps?: unknown; findings?: unknown };
          cursor?: { id: string };
          skip?: number;
          take?: number;
        }) => {
          const matched = this.reviewRuns
            .filter((r) => {
              if (where.userId !== undefined && r.userId !== where.userId) return false;
              if (where.createdAt?.lt && !(r.createdAt < where.createdAt.lt)) return false;
              return true;
            })
            .sort((a, b) => {
              const diff = b.createdAt.getTime() - a.createdAt.getTime();
              return diff !== 0 ? diff : b.id.localeCompare(a.id);
            });

          let startIndex = 0;
          if (cursor) {
            const idx = matched.findIndex((r) => r.id === cursor.id);
            startIndex = idx >= 0 ? idx + (skip ?? 0) : matched.length;
          } else if (skip) {
            startIndex = skip;
          }
          const sliced =
            take !== undefined
              ? matched.slice(startIndex, startIndex + take)
              : matched.slice(startIndex);

          return Promise.resolve(
            sliced.map((r) => {
              if (include) {
                return {
                  ...r,
                  runSteps: this.runSteps
                    .filter((s) => s.runId === r.id)
                    .sort((a, b) => a.seq - b.seq),
                  findings: this.findings.filter((f) => f.runId === r.id),
                };
              }
              return projectFields({ ...r }, select);
            }),
          );
        },
        findFirst: ({
          where,
          include,
        }: {
          where: { id: string; userId: string };
          include?: { runSteps?: unknown; findings?: unknown };
        }) => {
          const found = this.reviewRuns.find((r) => r.id === where.id && r.userId === where.userId);
          if (!found) {
            return Promise.resolve(null);
          }
          if (include) {
            return Promise.resolve({
              ...found,
              runSteps: this.runSteps
                .filter((s) => s.runId === found.id)
                .sort((a, b) => a.seq - b.seq),
              findings: this.findings.filter((f) => f.runId === found.id),
            });
          }
          return Promise.resolve({ ...found });
        },
        deleteMany: ({ where }: { where: { userId?: string; id?: { in: string[] } } }) => {
          const before = this.reviewRuns.length;
          this.reviewRuns = this.reviewRuns.filter((r) => {
            if (where.userId !== undefined && r.userId === where.userId) return false;
            if (where.id?.in && where.id.in.includes(r.id)) return false;
            return true;
          });
          return Promise.resolve({ count: before - this.reviewRuns.length });
        },
      },

      runStep: {
        create: ({
          data,
        }: {
          data: {
            runId: string;
            seq: number;
            kind: 'plan' | 'tool_call' | 'observation' | 'error' | 'final';
            payload: unknown;
          };
        }) => {
          const now = new Date();
          const created: MemRunStep = {
            id: crypto.randomUUID(),
            runId: data.runId,
            seq: data.seq,
            kind: data.kind,
            payload: data.payload,
            createdAt: now,
            updatedAt: now,
          };
          this.runSteps.push(created);
          return Promise.resolve({ ...created });
        },
        findMany: ({ where }: { where: { runId: string; seq?: { gt?: number } } }) => {
          const rows = this.runSteps
            .filter(
              (s) =>
                s.runId === where.runId && (where.seq?.gt === undefined || s.seq > where.seq.gt),
            )
            .sort((a, b) => a.seq - b.seq)
            .map((s) => ({ ...s }));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { runId: { in: string[] } } }) => {
          const before = this.runSteps.length;
          this.runSteps = this.runSteps.filter((s) => !where.runId.in.includes(s.runId));
          return Promise.resolve({ count: before - this.runSteps.length });
        },
      },

      finding: {
        create: ({ data }: { data: Omit<MemFinding, 'id' | 'createdAt' | 'updatedAt'> }) => {
          const now = new Date();
          const created: MemFinding = {
            ...data,
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
          };
          this.findings.push(created);
          return Promise.resolve({ ...created });
        },
        findFirst: ({ where }: { where: { id: string; run?: { userId: string } } }) => {
          const found = this.findings.find((f) => {
            if (f.id !== where.id) return false;
            if (where.run) {
              const parent = this.reviewRuns.find((r) => r.id === f.runId);
              if (!parent || parent.userId !== where.run.userId) return false;
            }
            return true;
          });
          return Promise.resolve(found ? { ...found } : null);
        },
        update: ({ where, data }: { where: { id: string }; data: Partial<MemFinding> }) => {
          const idx = this.findings.findIndex((f) => f.id === where.id);
          const existing = this.findings[idx];
          if (!existing) throw new Error('Finding not found');
          const updated: MemFinding = { ...existing, ...data, updatedAt: new Date() };
          this.findings[idx] = updated;
          return Promise.resolve({ ...updated });
        },
        updateMany: ({
          where,
          data,
        }: {
          where: {
            id?: { in: string[] };
            runId?: string;
            status?: MemFinding['status'];
            verified?: boolean;
          };
          data: Partial<MemFinding>;
        }) => {
          let count = 0;
          this.findings = this.findings.map((f) => {
            if (where.id?.in && !where.id.in.includes(f.id)) return f;
            if (where.runId !== undefined && f.runId !== where.runId) return f;
            if (where.status !== undefined && f.status !== where.status) return f;
            if (where.verified !== undefined && f.verified !== where.verified) return f;
            count += 1;
            return { ...f, ...data, updatedAt: new Date() };
          });
          return Promise.resolve({ count });
        },
        findMany: ({ where }: { where: { runId: string } }) => {
          const rows = this.findings.filter((f) => f.runId === where.runId).map((f) => ({ ...f }));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { runId: { in: string[] } } }) => {
          const before = this.findings.length;
          this.findings = this.findings.filter((f) => !where.runId.in.includes(f.runId));
          return Promise.resolve({ count: before - this.findings.length });
        },
      },

      auditLog: {
        create: ({ data }: { data: { userId: string; action: string } }) => {
          const now = new Date();
          const created: MemAuditLog = {
            id: crypto.randomUUID(),
            userId: data.userId,
            action: data.action,
            createdAt: now,
            updatedAt: now,
          };
          this.auditLogs.push(created);
          return Promise.resolve({ ...created });
        },
        findMany: ({
          where,
          select,
        }: {
          where: { userId: string };
          select?: Record<string, boolean>;
        }) => {
          const rows = this.auditLogs
            .filter((a) => a.userId === where.userId)
            .map((a) => projectFields({ ...a }, select));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { userId: string } }) => {
          const before = this.auditLogs.length;
          this.auditLogs = this.auditLogs.filter((a) => a.userId !== where.userId);
          return Promise.resolve({ count: before - this.auditLogs.length });
        },
      },

      refreshToken: {
        create: ({
          data,
        }: {
          data: Omit<MemRefreshToken, 'revokedAt' | 'replacedById' | 'createdAt' | 'updatedAt'>;
        }) => {
          const now = new Date();
          const created: MemRefreshToken = {
            ...data,
            revokedAt: null,
            replacedById: null,
            createdAt: now,
            updatedAt: now,
          };
          this.refreshTokens.push(created);
          return Promise.resolve({ ...created });
        },
        findUnique: ({ where }: { where: { tokenHash: string } }) => {
          const found = this.refreshTokens.find((t) => t.tokenHash === where.tokenHash);
          return Promise.resolve(found ? { ...found } : null);
        },
        update: ({ where, data }: { where: { id: string }; data: Partial<MemRefreshToken> }) => {
          const idx = this.refreshTokens.findIndex((t) => t.id === where.id);
          const existing = this.refreshTokens[idx];
          if (!existing) throw new Error('RefreshToken not found');
          const updated = { ...existing, ...data, updatedAt: new Date() };
          this.refreshTokens[idx] = updated;
          return Promise.resolve({ ...updated });
        },
        updateMany: ({
          where,
          data,
        }: {
          where: { familyId?: string; userId?: string; revokedAt?: null };
          data: Partial<MemRefreshToken>;
        }) => {
          let count = 0;
          this.refreshTokens = this.refreshTokens.map((t) => {
            if (where.familyId !== undefined && t.familyId !== where.familyId) return t;
            if (where.userId !== undefined && t.userId !== where.userId) return t;
            if (where.revokedAt === null && t.revokedAt !== null) return t;
            count += 1;
            return { ...t, ...data, updatedAt: new Date() };
          });
          return Promise.resolve({ count });
        },
        deleteMany: ({ where }: { where: { userId: string } }) => {
          const before = this.refreshTokens.length;
          this.refreshTokens = this.refreshTokens.filter((t) => t.userId !== where.userId);
          return Promise.resolve({ count: before - this.refreshTokens.length });
        },
      },

      verificationToken: {
        create: ({
          data,
        }: {
          data: Omit<MemVerificationToken, 'id' | 'usedAt' | 'createdAt' | 'updatedAt'>;
        }) => {
          const now = new Date();
          const created: MemVerificationToken = {
            ...data,
            id: crypto.randomUUID(),
            usedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          this.verificationTokens.push(created);
          return Promise.resolve({ ...created });
        },
        findUnique: ({ where }: { where: { tokenHash: string } }) => {
          const found = this.verificationTokens.find((t) => t.tokenHash === where.tokenHash);
          return Promise.resolve(found ? { ...found } : null);
        },
        update: ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<MemVerificationToken>;
        }) => {
          const idx = this.verificationTokens.findIndex((t) => t.id === where.id);
          const existing = this.verificationTokens[idx];
          if (!existing) throw new Error('VerificationToken not found');
          const updated = { ...existing, ...data, updatedAt: new Date() };
          this.verificationTokens[idx] = updated;
          return Promise.resolve({ ...updated });
        },
        updateMany: ({
          where,
          data,
        }: {
          where: {
            userId?: string;
            purpose?: 'email_verification' | 'password_reset';
            usedAt?: null;
          };
          data: Partial<MemVerificationToken>;
        }) => {
          let count = 0;
          this.verificationTokens = this.verificationTokens.map((t) => {
            if (where.userId !== undefined && t.userId !== where.userId) return t;
            if (where.purpose !== undefined && t.purpose !== where.purpose) return t;
            if (where.usedAt === null && t.usedAt !== null) return t;
            count += 1;
            return { ...t, ...data, updatedAt: new Date() };
          });
          return Promise.resolve({ count });
        },
        deleteMany: ({ where }: { where: { userId: string } }) => {
          const before = this.verificationTokens.length;
          this.verificationTokens = this.verificationTokens.filter(
            (t) => t.userId !== where.userId,
          );
          return Promise.resolve({ count: before - this.verificationTokens.length });
        },
      },

      ctoSession: {
        create: ({
          data,
        }: {
          data: {
            userId: string;
            title: string;
            goalPrompt: string;
            sourceType?: string;
            sourceRef?: string;
            status: string;
          };
        }) => {
          const now = new Date();
          const created: MemCtoSession = {
            id: crypto.randomUUID(),
            userId: data.userId,
            title: data.title,
            goalPrompt: data.goalPrompt,
            sourceType: data.sourceType ?? 'none',
            sourceRef: data.sourceRef ?? '',
            status: data.status,
            createdAt: now,
            updatedAt: now,
          };
          this.ctoSessions.push(created);
          return Promise.resolve({ ...created });
        },
        updateMany: ({
          where,
          data,
        }: {
          where: { id?: string; userId?: string };
          data: Partial<MemCtoSession>;
        }) => {
          let count = 0;
          this.ctoSessions = this.ctoSessions.map((s) => {
            if (where.id !== undefined && s.id !== where.id) return s;
            if (where.userId !== undefined && s.userId !== where.userId) return s;
            count += 1;
            return { ...s, ...data, updatedAt: new Date() };
          });
          return Promise.resolve({ count });
        },
        findMany: ({
          where,
          select,
          include,
          cursor,
          skip,
          take,
        }: {
          where: { userId?: string; createdAt?: { lt: Date } };
          select?: Record<string, boolean>;
          include?: { messages?: unknown; workstreams?: unknown };
          cursor?: { id: string };
          skip?: number;
          take?: number;
        }) => {
          const matched = this.ctoSessions
            .filter((s) => {
              if (where.userId !== undefined && s.userId !== where.userId) return false;
              if (where.createdAt?.lt && !(s.createdAt < where.createdAt.lt)) return false;
              return true;
            })
            .sort((a, b) => {
              const diff = b.createdAt.getTime() - a.createdAt.getTime();
              return diff !== 0 ? diff : b.id.localeCompare(a.id);
            });

          let startIndex = 0;
          if (cursor) {
            const idx = matched.findIndex((s) => s.id === cursor.id);
            startIndex = idx >= 0 ? idx + (skip ?? 0) : matched.length;
          } else if (skip) {
            startIndex = skip;
          }
          const sliced =
            take !== undefined
              ? matched.slice(startIndex, startIndex + take)
              : matched.slice(startIndex);

          return Promise.resolve(
            sliced.map((s) => {
              if (include) {
                return {
                  ...s,
                  messages: this.ctoMessages
                    .filter((m) => m.sessionId === s.id)
                    .sort((a, b) => a.seq - b.seq),
                  workstreams: this.ctoWorkstreams.filter((w) => w.sessionId === s.id),
                };
              }
              return projectFields({ ...s }, select);
            }),
          );
        },
        findFirst: ({
          where,
          select,
          include,
        }: {
          where: { id: string; userId: string };
          select?: Record<string, boolean>;
          include?: { messages?: unknown; workstreams?: unknown };
        }) => {
          const found = this.ctoSessions.find(
            (s) => s.id === where.id && s.userId === where.userId,
          );
          if (!found) {
            return Promise.resolve(null);
          }
          if (include) {
            return Promise.resolve({
              ...found,
              messages: this.ctoMessages
                .filter((m) => m.sessionId === found.id)
                .sort((a, b) => a.seq - b.seq),
              workstreams: this.ctoWorkstreams.filter((w) => w.sessionId === found.id),
            });
          }
          return Promise.resolve(projectFields({ ...found }, select));
        },
        deleteMany: ({ where }: { where: { userId?: string; id?: { in: string[] } } }) => {
          const before = this.ctoSessions.length;
          this.ctoSessions = this.ctoSessions.filter((s) => {
            if (where.userId !== undefined && s.userId === where.userId) return false;
            if (where.id?.in && where.id.in.includes(s.id)) return false;
            return true;
          });
          return Promise.resolve({ count: before - this.ctoSessions.length });
        },
      },

      ctoMessage: {
        create: ({
          data,
        }: {
          data: {
            sessionId: string;
            seq: number;
            role: MemCtoMessageRole;
            content: string;
            payload?: unknown;
          };
        }) => {
          const now = new Date();
          const created: MemCtoMessage = {
            id: crypto.randomUUID(),
            sessionId: data.sessionId,
            seq: data.seq,
            role: data.role,
            content: data.content,
            payload: data.payload ?? null,
            createdAt: now,
            updatedAt: now,
          };
          this.ctoMessages.push(created);
          return Promise.resolve({ ...created });
        },
        findMany: ({ where }: { where: { sessionId: string; seq?: { gt?: number } } }) => {
          const rows = this.ctoMessages
            .filter(
              (m) =>
                m.sessionId === where.sessionId &&
                (where.seq?.gt === undefined || m.seq > where.seq.gt),
            )
            .sort((a, b) => a.seq - b.seq)
            .map((m) => ({ ...m }));
          return Promise.resolve(rows);
        },
        deleteMany: ({ where }: { where: { sessionId: { in: string[] } } }) => {
          const before = this.ctoMessages.length;
          this.ctoMessages = this.ctoMessages.filter(
            (m) => !where.sessionId.in.includes(m.sessionId),
          );
          return Promise.resolve({ count: before - this.ctoMessages.length });
        },
      },

      ctoWorkstream: {
        upsert: ({
          where,
          create,
          update,
        }: {
          where: { sessionId_category: { sessionId: string; category: MemCtoWorkstreamCategory } };
          create: Omit<MemCtoWorkstream, 'id' | 'status' | 'createdAt' | 'updatedAt'> &
            Partial<Pick<MemCtoWorkstream, 'status'>>;
          update: Partial<MemCtoWorkstream>;
        }) => {
          const idx = this.ctoWorkstreams.findIndex(
            (w) =>
              w.sessionId === where.sessionId_category.sessionId &&
              w.category === where.sessionId_category.category,
          );
          const now = new Date();
          const existing = idx >= 0 ? this.ctoWorkstreams[idx] : undefined;
          if (existing) {
            const next: MemCtoWorkstream = { ...existing, ...update, updatedAt: now };
            this.ctoWorkstreams[idx] = next;
            return Promise.resolve({ ...next });
          }
          const created: MemCtoWorkstream = {
            id: crypto.randomUUID(),
            sessionId: create.sessionId,
            category: create.category,
            title: create.title,
            summary: create.summary,
            tasks: create.tasks,
            dependencies: create.dependencies,
            risks: create.risks,
            status: create.status ?? 'pending',
            createdAt: now,
            updatedAt: now,
          };
          this.ctoWorkstreams.push(created);
          return Promise.resolve({ ...created });
        },
        findFirst: ({
          where,
        }: {
          where: {
            id?: string;
            sessionId?: string;
            category?: MemCtoWorkstreamCategory;
            session?: { userId: string };
          };
        }) => {
          const found = this.ctoWorkstreams.find((w) => {
            if (where.id !== undefined && w.id !== where.id) return false;
            if (where.sessionId !== undefined && w.sessionId !== where.sessionId) return false;
            if (where.category !== undefined && w.category !== where.category) return false;
            if (where.session) {
              const parent = this.ctoSessions.find((s) => s.id === w.sessionId);
              if (!parent || parent.userId !== where.session.userId) return false;
            }
            return true;
          });
          return Promise.resolve(found ? { ...found } : null);
        },
        findMany: ({ where }: { where: { sessionId: string } }) => {
          return Promise.resolve(
            this.ctoWorkstreams
              .filter((w) => w.sessionId === where.sessionId)
              .map((w) => ({ ...w })),
          );
        },
        update: ({ where, data }: { where: { id: string }; data: Partial<MemCtoWorkstream> }) => {
          const idx = this.ctoWorkstreams.findIndex((w) => w.id === where.id);
          const existing = this.ctoWorkstreams[idx];
          if (!existing) throw new Error('CtoWorkstream not found');
          const updated: MemCtoWorkstream = { ...existing, ...data, updatedAt: new Date() };
          this.ctoWorkstreams[idx] = updated;
          return Promise.resolve({ ...updated });
        },
        deleteMany: ({ where }: { where: { sessionId: { in: string[] } } }) => {
          const before = this.ctoWorkstreams.length;
          this.ctoWorkstreams = this.ctoWorkstreams.filter(
            (w) => !where.sessionId.in.includes(w.sessionId),
          );
          return Promise.resolve({ count: before - this.ctoWorkstreams.length });
        },
      },

      $queryRaw: async () => {
        if (!this.healthy) {
          throw new Error('Database unreachable');
        }
        return Promise.resolve([{ '?column?': 1 }]);
      },

      $transaction: async <T>(fn: (tx: DbClient) => Promise<T>): Promise<T> => {
        return fn(client as unknown as DbClient);
      },
    };

    return client as unknown as DbClient;
  }
}
