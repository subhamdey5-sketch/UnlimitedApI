import type { AppEnv } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { DbClient } from '../lib/prisma.js';
import { HttpError } from '../middleware/error.middleware.js';
import { parseGitHubPrUrl } from '../agent/githubClient.js';
import type {
  GitHubPrClient,
  GitHubRepoSummary,
  GitHubReviewCommentInput,
} from '../agent/types.js';

const REQUIRED_CLASSIC_SCOPES = new Set(['repo', 'public_repo']);

export interface SafeCredentialSummary {
  id: string;
  scopes: string;
  createdAt: Date;
  updatedAt: Date;
}

export class GitHubService {
  private readonly db: DbClient;
  private readonly env: AppEnv;
  private readonly githubClient: GitHubPrClient;

  constructor(db: DbClient, env: AppEnv, githubClient: GitHubPrClient) {
    this.db = db;
    this.env = env;
    this.githubClient = githubClient;
  }

  /**
   * Validates a GitHub PAT's scopes, encrypts it with AES-256-GCM (AAD = userId), and stores it.
   * Never returns the plaintext token, IV, or auth tag.
   */
  async saveToken(userId: string, rawToken: string): Promise<SafeCredentialSummary> {
    if (!this.githubClient.validateTokenScopes) {
      throw new HttpError(500, 'GitHub token validation is unavailable.', 'INTERNAL_ERROR');
    }

    const validation = await this.githubClient.validateTokenScopes(rawToken);
    if (!validation.valid) {
      throw new HttpError(400, 'GitHub token is invalid.', 'VALIDATION_ERROR');
    }

    const isFineGrained = validation.scopes.includes('fine-grained');
    const hasRequiredScope =
      isFineGrained || validation.scopes.some((s) => REQUIRED_CLASSIC_SCOPES.has(s));

    if (!hasRequiredScope) {
      throw new HttpError(
        400,
        'GitHub token must include "repo" or "public_repo" scope (or be a fine-grained PR token).',
        'INSUFFICIENT_GITHUB_SCOPES',
      );
    }

    const scopesLabel = validation.scopes.join(',');
    const encrypted = encryptSecret(rawToken, this.env.ENCRYPTION_KEY, userId);

    const saved = await this.db.$transaction(async (tx) => {
      await tx.githubCredential.deleteMany({ where: { userId } });
      const created = await tx.githubCredential.create({
        data: {
          userId,
          encryptedToken: encrypted.encryptedToken,
          iv: encrypted.iv,
          authTag: encrypted.authTag,
          scopes: scopesLabel,
        },
        select: {
          id: true,
          scopes: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'github_token_saved',
        },
      });
      return created;
    });

    return saved;
  }

  /**
   * Previews or idempotently posts ONLY approved & verified findings for a user-owned PR run.
   */
  async postApprovedFindings(
    userId: string,
    runId: string,
    confirm: boolean,
  ): Promise<
    | {
        confirmationRequired: true;
        targetPrUrl: string;
        count: number;
        preview: Array<{
          findingId: string;
          filePath: string;
          lineStart: number;
          lineEnd: number;
          severity: string;
          title: string;
          commentBody: string;
        }>;
      }
    | {
        confirmationRequired: false;
        postedCount: number;
        alreadyPosted: boolean;
        githubReviewId?: number;
        githubReviewUrl?: string;
        postedFindingIds: string[];
      }
  > {
    const run = await this.db.reviewRun.findFirst({
      where: { id: runId, userId },
      include: { findings: { orderBy: { createdAt: 'asc' } } },
    });

    if (!run) {
      throw new HttpError(404, 'Review run not found', 'NOT_FOUND');
    }

    if (run.sourceType !== 'github_pr') {
      throw new HttpError(
        400,
        'Only GitHub Pull Request runs can post comments to GitHub.',
        'VALIDATION_ERROR',
      );
    }

    const approvedVerified = run.findings.filter((f) => f.status === 'approved' && f.verified);
    const alreadyPostedCount = run.findings.filter((f) => f.status === 'posted').length;

    const preview = approvedVerified.map((f) => ({
      findingId: f.id,
      filePath: f.filePath,
      lineStart: f.lineStart,
      lineEnd: f.lineEnd,
      severity: f.severity,
      title: f.title,
      commentBody: `[${f.severity.toUpperCase()}] ${f.title}\n\n${f.explanation}${
        f.suggestedFix ? `\n\nSuggested fix:\n${f.suggestedFix}` : ''
      }`,
    }));

    if (!confirm) {
      return {
        confirmationRequired: true,
        targetPrUrl: run.sourceRef,
        count: preview.length,
        preview,
      };
    }

    if (approvedVerified.length === 0) {
      if (alreadyPostedCount > 0) {
        // Idempotent no-op when approved findings were already posted
        return {
          confirmationRequired: false,
          postedCount: 0,
          alreadyPosted: true,
          postedFindingIds: [],
        };
      }
      throw new HttpError(
        400,
        'No approved and verified findings are ready to post.',
        'NO_APPROVED_FINDINGS',
      );
    }

    const creds = await this.db.githubCredential.findMany({
      where: { userId },
      select: { encryptedToken: true, iv: true, authTag: true },
    });
    const cred = creds[0];
    if (!cred) {
      throw new HttpError(
        400,
        'A saved GitHub token is required before posting comments.',
        'GITHUB_TOKEN_REQUIRED',
      );
    }

    const decryptedToken = decryptSecret(
      {
        encryptedToken: cred.encryptedToken,
        iv: cred.iv,
        authTag: cred.authTag,
      },
      this.env.ENCRYPTION_KEY,
      userId,
    );

    if (!this.githubClient.postPrReviewComments) {
      throw new HttpError(500, 'GitHub posting client is unavailable.', 'INTERNAL_ERROR');
    }

    const pr = parseGitHubPrUrl(run.sourceRef);
    const comments: GitHubReviewCommentInput[] = preview.map((item) => ({
      path: item.filePath,
      line: item.lineEnd,
      body: item.commentBody,
    }));

    const ghResult = await this.githubClient.postPrReviewComments(pr, decryptedToken, comments);
    const targetIds = approvedVerified.map((f) => f.id);

    await this.db.$transaction(async (tx) => {
      await tx.finding.updateMany({
        where: {
          id: { in: targetIds },
          runId: run.id,
          status: 'approved',
          verified: true,
        },
        data: { status: 'posted' },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: 'github_comments_posted',
        },
      });
    });

    return {
      confirmationRequired: false,
      postedCount: targetIds.length,
      alreadyPosted: false,
      githubReviewId: ghResult.reviewId,
      githubReviewUrl: ghResult.htmlUrl,
      postedFindingIds: targetIds,
    };
  }

  /**
   * Lists repositories accessible via the user's encrypted GitHub token.
   * Returns { connected: false, repos: [] } if the user has not connected a token yet.
   */
  async listConnectedRepos(
    userId: string,
  ): Promise<{ connected: boolean; repos: GitHubRepoSummary[] }> {
    const credentials = await this.db.githubCredential.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const credential = credentials[0];

    if (!credential) {
      return { connected: false, repos: [] };
    }

    if (!this.githubClient.listUserRepos) {
      return { connected: true, repos: [] };
    }

    const decryptedToken = decryptSecret(
      {
        encryptedToken: credential.encryptedToken,
        iv: credential.iv,
        authTag: credential.authTag,
      },
      this.env.ENCRYPTION_KEY,
      userId,
    );

    const repos = await this.githubClient.listUserRepos(decryptedToken);
    return { connected: true, repos };
  }
}
