import { GITHUB_MERGE_STATUS_CONTEXT } from '@relayforge/engineering-domain';

export interface GitHubIntegrationConfig {
  /** Fine-grained / GitHub App installation token; null disables the gate. */
  token: string | null;
  apiBaseUrl: string;
  webhookSecret: string | null;
  /** Repository allowlist (`owner/name`, case-insensitive). Empty denies all. */
  allowedRepositories: string[];
  statusContext: string;
  consoleBaseUrl: string | null;
  timeoutMs: number;
}

export const GITHUB_CONFIG = Symbol('GITHUB_CONFIG');
export const GITHUB_SERVICE = Symbol('GITHUB_SERVICE');

const DEFAULT_API_BASE_URL = 'https://api.github.com';

function parseAllowlist(raw: string | undefined): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function loadGitHubIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): GitHubIntegrationConfig {
  const token = env.GITHUB_TOKEN?.trim();
  const apiBaseUrl = (env.GITHUB_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET?.trim() || null;
  return {
    token: token && token.length > 0 ? token : null,
    apiBaseUrl,
    webhookSecret,
    allowedRepositories: parseAllowlist(env.GITHUB_ALLOWED_REPOSITORIES),
    statusContext: env.GITHUB_MERGE_STATUS_CONTEXT?.trim() || GITHUB_MERGE_STATUS_CONTEXT,
    consoleBaseUrl: env.CONSOLE_BASE_URL?.trim().replace(/\/+$/, '') || null,
    timeoutMs: Number(env.GITHUB_HTTP_TIMEOUT_MS ?? 8000),
  };
}

export function isGitHubEnabled(config: GitHubIntegrationConfig): boolean {
  return Boolean(config.token) && config.allowedRepositories.length > 0;
}

export function isRepositoryAllowed(config: GitHubIntegrationConfig, repository: string): boolean {
  return config.allowedRepositories.includes(repository.trim().toLowerCase());
}
