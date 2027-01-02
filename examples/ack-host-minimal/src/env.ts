import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Variables the host may inject through `<NAME>_FILE` secret files. */
export const HOST_SECRET_FILE_VARIABLES = [
  'DATABASE_URL',
  'AUTH_JWT_SECRET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
] as const;

/**
 * Local `.env` lookup order: the example directory first, then the repository
 * root (monorepo development convenience). Resolved from this module so both
 * `src/` and `dist/` layouts point at the same files.
 */
export const DEFAULT_HOST_ENV_FILES = [
  path.resolve(__dirname, '../.env'),
  path.resolve(__dirname, '../../../.env'),
];

export interface HostEnvLoadResult {
  loadedFiles: string[];
  loadedSecrets: string[];
}

export interface LoadHostEnvOptions {
  env?: NodeJS.ProcessEnv;
  envFiles?: string[];
}

/** Minimal `.env` parser: KEY=VALUE lines, optional quotes, ignores comments. */
export function parseEnvFile(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key in parsed) continue;
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

/**
 * Controlled secret injection for containers/secret managers. Explicit process
 * environment variables always win; unreadable files fail fast; empty files
 * leave the variable unset so application configuration validation decides.
 */
export function resolveSecretFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = [];
  for (const target of HOST_SECRET_FILE_VARIABLES) {
    const filePath = env[`${target}_FILE`];
    if (!filePath) continue;
    const existing = env[target];
    if (existing !== undefined && existing.length > 0) continue;
    const content = readFileSync(filePath, 'utf8').replace(/[\r\n]+$/, '');
    if (content.length === 0) continue;
    env[target] = content;
    loaded.push(target);
  }
  return loaded;
}

/** Loads local env files (without overriding explicit env) then resolves `_FILE` secrets. */
export function loadHostEnv(options: LoadHostEnvOptions = {}): HostEnvLoadResult {
  const env = options.env ?? process.env;
  const envFiles = options.envFiles ?? DEFAULT_HOST_ENV_FILES;
  const loadedFiles: string[] = [];
  for (const file of envFiles) {
    if (!existsSync(file)) continue;
    const parsed = parseEnvFile(readFileSync(file, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (env[key] === undefined) env[key] = value;
    }
    loadedFiles.push(file);
  }
  return { loadedFiles, loadedSecrets: resolveSecretFiles(env) };
}
