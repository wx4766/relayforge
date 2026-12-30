import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { ERROR_CODES } from '@relayforge/ack-api';
import { apiError } from '../../common/api-error';
import { recordGitHubRateLimited, recordGitHubRequest } from '../../observability/metrics';
import { withSpan } from '../../observability/tracing';
import {
  GITHUB_CONFIG,
  isGitHubEnabled,
  isRepositoryAllowed,
  type GitHubIntegrationConfig,
} from './github.config';

export interface GitHubPullRequest {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  headSha: string;
  baseRef: string;
  baseSha: string | null;
  mergeCommitSha: string | null;
}

export interface GitHubStatusResult {
  state: 'success' | 'failure' | 'pending' | 'error';
  context: string;
  targetUrl: string | null;
}

const REPOSITORY_PATH_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const COMMIT_PATH_PATTERN = /^[0-9a-f]{7,64}$/;

function statusError(message: string): never {
  throw apiError(HttpStatus.BAD_GATEWAY, ERROR_CODES.INTERNAL_ERROR, message);
}

/**
 * Minimal GitHub integration (M7-03): read a pull request's current head/base
 * and publish the `relayforge/merge-authorization` commit status bound to an
 * exact SHA. It deliberately never merges code; branch protection enforces the
 * required status check. Only repositories on the allowlist are contacted, and
 * credentials are never logged.
 */
@Injectable()
export class GitHubService {
  constructor(@Inject(GITHUB_CONFIG) private readonly config: GitHubIntegrationConfig) {}

  enabled(): boolean {
    return isGitHubEnabled(this.config);
  }

  allowed(repository: string): boolean {
    return isRepositoryAllowed(this.config, repository);
  }

  statusContext(): string {
    return this.config.statusContext;
  }

  webhookConfigured(): boolean {
    return Boolean(this.config.webhookSecret);
  }

  targetUrl(patchProposalId: string): string | null {
    if (!this.config.consoleBaseUrl) return null;
    return `${this.config.consoleBaseUrl}/#/defects?patch=${encodeURIComponent(patchProposalId)}`;
  }

  /** Dependency health probe (does not throw); cached by the health service. */
  async checkHealth(): Promise<{ ok: boolean; detail?: string }> {
    if (!this.enabled()) return { ok: true, detail: 'disabled' };
    try {
      const response = await this.request('rate_limit.get', '/rate_limit', { method: 'GET' });
      return response.ok
        ? { ok: true }
        : { ok: false, detail: `GitHub API responded with HTTP ${response.status}` };
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof Error ? error.message : 'GitHub API request failed',
      };
    }
  }

  private requireConfigured(): { token: string } {
    if (!this.config.token) {
      throw apiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        ERROR_CODES.INTERNAL_ERROR,
        'GitHub integration is not configured',
      );
    }
    return { token: this.config.token };
  }

  private assertTarget(repository: string, sha?: string): void {
    if (!REPOSITORY_PATH_PATTERN.test(repository)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid repository');
    }
    if (sha !== undefined && !COMMIT_PATH_PATTERN.test(sha)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid commit SHA');
    }
    if (!isRepositoryAllowed(this.config, repository)) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        'Repository is not allowed for GitHub integration',
      );
    }
  }

  private async request(operation: string, path: string, init: RequestInit): Promise<Response> {
    const startedAt = performance.now();
    return withSpan(
      `github.api ${operation}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.request.method': init.method ?? 'GET',
          'relayforge.github_operation': operation,
          'relayforge.github_path': path,
        },
      },
      async (span) => {
        const { token } = this.requireConfigured();
        let response: Response;
        try {
          response = await fetch(`${this.config.apiBaseUrl}${path}`, {
            ...init,
            headers: {
              accept: 'application/vnd.github+json',
              authorization: `Bearer ${token}`,
              'x-github-api-version': '2022-11-28',
              'user-agent': 'relayforge-merge-gate/0.1',
              ...(init.headers ?? {}),
            },
            signal: AbortSignal.timeout(this.config.timeoutMs),
          });
        } catch {
          recordGitHubRequest(operation, 'error', 'network');
          span.setAttribute('relayforge.outcome', 'error');
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'GitHub API request failed' });
          return statusError('GitHub API request failed');
        }
        const statusClass = `${Math.floor(response.status / 100)}xx`;
        const outcome = response.ok ? 'success' : 'error';
        const rateLimited =
          response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0';
        span.setAttribute('http.response.status_code', response.status);
        span.setAttribute('relayforge.outcome', outcome);
        span.setAttribute(
          'relayforge.github_duration_seconds',
          (performance.now() - startedAt) / 1000,
        );
        if (rateLimited) {
          span.setAttribute('relayforge.github_rate_limited', true);
          recordGitHubRateLimited(operation);
        }
        recordGitHubRequest(operation, outcome, statusClass);
        if (!response.ok) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: `GitHub API responded with HTTP ${response.status}`,
          });
        }
        return response;
      },
    );
  }

  async getPullRequest(repository: string, number: number): Promise<GitHubPullRequest | null> {
    this.assertTarget(repository);
    if (!Number.isInteger(number) || number < 1) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid PR number');
    }
    const response = await this.request(
      'pull_request.get',
      `/repos/${repository}/pulls/${number}`,
      {
        method: 'GET',
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) statusError(`GitHub pull request lookup failed (HTTP ${response.status})`);
    const body = (await response.json()) as {
      number?: number;
      state?: string;
      merged?: boolean;
      merge_commit_sha?: string | null;
      draft?: boolean;
      head?: { sha?: string };
      base?: { ref?: string; sha?: string };
    };
    const headSha = body.head?.sha;
    const baseRef = body.base?.ref;
    if (
      typeof body.number !== 'number' ||
      body.number !== number ||
      (body.state !== 'open' && body.state !== 'closed') ||
      typeof headSha !== 'string' ||
      !COMMIT_PATH_PATTERN.test(headSha) ||
      typeof baseRef !== 'string' ||
      baseRef.length === 0 ||
      baseRef.length > 200
    ) {
      statusError('GitHub pull request response is malformed');
    }
    const baseSha =
      typeof body.base?.sha === 'string' && COMMIT_PATH_PATTERN.test(body.base.sha)
        ? body.base.sha
        : null;
    return {
      number: body.number,
      state: body.state,
      merged: body.merged === true,
      draft: body.draft === true,
      headSha,
      baseRef,
      baseSha,
      mergeCommitSha: typeof body.merge_commit_sha === 'string' ? body.merge_commit_sha : null,
    };
  }

  async setCommitStatus(
    repository: string,
    sha: string,
    input: { state: GitHubStatusResult['state']; description: string },
  ): Promise<GitHubStatusResult> {
    this.assertTarget(repository, sha);
    const description = input.description.trim().slice(0, 140) || input.state;
    const targetUrl = null;
    const response = await this.request(
      'commit_status.create',
      `/repos/${repository}/statuses/${sha}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          state: input.state,
          context: this.config.statusContext,
          description,
          ...(this.config.consoleBaseUrl ? { target_url: this.config.consoleBaseUrl } : {}),
        }),
      },
    );
    if (!response.ok) statusError(`GitHub commit status update failed (HTTP ${response.status})`);
    return { state: input.state, context: this.config.statusContext, targetUrl };
  }

  /**
   * Verifies `X-Hub-Signature-256: sha256=<hex>` with constant-time compare.
   * Fail-closed when no webhook secret is configured.
   */
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    const secret = this.config.webhookSecret;
    if (!secret || !signatureHeader) return false;
    const match = /^sha256=([0-9a-f]{64})$/.exec(signatureHeader.trim());
    if (!match) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    let provided: Buffer;
    try {
      provided = Buffer.from(match[1] as string, 'hex');
    } catch {
      return false;
    }
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  }
}
