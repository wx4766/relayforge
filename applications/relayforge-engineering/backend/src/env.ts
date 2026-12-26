import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Loads the repository-root `.env` when it exists (local development only).
 * Variables already present in the process environment win over file values.
 * Resolution is relative to this module so it works from both `src/` (tsx) and
 * `dist/` (compiled) layouts.
 */
export function loadLocalEnv(): void {
  const envPath = path.resolve(__dirname, '../../../../.env');
  if (!existsSync(envPath)) return;
  try {
    process.loadEnvFile(envPath);
  } catch {
    // A malformed local .env must not mask the configuration error it causes.
  }
}
