import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SECRET_FILE_SUFFIX = '_FILE';

/**
 * Variables that may be populated from `<NAME>_FILE`. An explicit allowlist
 * avoids interpreting unrelated process variables that happen to end in
 * `_FILE` (e.g. IDE integration variables) as secret file paths.
 */
export const SECRET_FILE_VARIABLES = [
  'DATABASE_URL',
  'AUTH_JWT_SECRET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'GITHUB_TOKEN',
  'GITHUB_WEBHOOK_SECRET',
  'VERIFICATION_TRUSTED_RUNNERS',
  'POSTGRES_PASSWORD',
] as const;

/**
 * Loads the repository-root `.env` when it exists (local development only),
 * then resolves `_FILE` secret variables. Variables already present in the
 * process environment win over file values. Resolution is relative to this
 * module so it works from both `src/` (tsx) and `dist/` (compiled) layouts.
 */
export function loadLocalEnv(): string[] {
  const envPath = path.resolve(__dirname, '../../../../.env');
  if (existsSync(envPath)) {
    try {
      process.loadEnvFile(envPath);
    } catch {
      // A malformed local .env must not mask the configuration error it causes.
    }
  }
  return loadFileSecrets(process.env);
}

/**
 * Controlled secret injection for containers/secret managers: for allowlisted
 * `<NAME>_FILE` variables pointing at a readable file, sets `<NAME>` to the
 * file content (trailing newlines stripped) when `<NAME>` is not already set
 * explicitly. Explicit environment variables always win. Unreadable files fail
 * fast; empty files leave the variable unset so optional secrets (e.g. an
 * unconfigured GitHub token) stay disabled while required secrets are rejected
 * by the application's own configuration validation. Secret contents are never
 * logged.
 */
export function loadFileSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = [];
  for (const target of SECRET_FILE_VARIABLES) {
    const key = `${target}${SECRET_FILE_SUFFIX}`;
    const filePath = env[key];
    if (!filePath) continue;
    const existing = env[target];
    if (existing !== undefined && existing.length > 0) continue;
    let content: string;
    try {
      content = readFileSync(filePath, 'utf8');
    } catch (error) {
      throw new Error(
        `Secret file for ${key} could not be read at ${filePath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const value = content.replace(/[\r\n]+$/, '');
    if (value.length === 0) continue;
    env[target] = value;
    loaded.push(target);
  }
  return loaded;
}
