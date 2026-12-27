#!/usr/bin/env node
/** Starts the demo Agent loop using credentials written by `pnpm demo:seed`. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const credentialsPath = resolve(
  root,
  process.env.DEMO_CREDENTIALS_FILE ?? '.demo/credentials.json',
);
if (!existsSync(credentialsPath)) {
  console.error(
    `[demo:agent] ${credentialsPath} not found. Run "pnpm demo:seed" (or "pnpm demo:up") first.`,
  );
  process.exit(1);
}
let credentials;
try {
  credentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
} catch {
  console.error(`[demo:agent] cannot parse ${credentialsPath}`);
  process.exit(1);
}
if (!credentials?.agent?.credentialId || !credentials?.agent?.secret) {
  console.error('[demo:agent] credentials file is missing agent.credentialId / agent.secret');
  process.exit(1);
}

const env = {
  ...process.env,
  RELAYFORGE_BASE_URL: process.env.RELAYFORGE_BASE_URL ?? credentials.baseUrl,
  RELAYFORGE_CREDENTIAL_ID: credentials.agent.credentialId,
  RELAYFORGE_AGENT_SECRET: credentials.agent.secret,
};

const child = spawn(
  process.execPath,
  [join(root, 'examples/connector-cli/relayforge-agent.mjs'), 'serve', ...process.argv.slice(2)],
  { stdio: 'inherit', env },
);

const forward = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 0));
