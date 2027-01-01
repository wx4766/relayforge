#!/usr/bin/env node
/**
 * CLI wrapper around the pilot Agent process manager.
 *
 * Usage:
 *   node scripts/pilot/agents-cli.mjs start [test|dev|verify|all]
 *   node scripts/pilot/agents-cli.mjs stop [test|dev|verify|all]
 *   node scripts/pilot/agents-cli.mjs status
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from './lib/config.mjs';
import { AGENT_SPECS, listAgentStatus, startAgent, stopAgent } from './lib/agents.mjs';

const [action = 'status', target = 'all'] = process.argv.slice(2);
const workspace = JSON.parse(readFileSync(join(STATE_DIR, 'workspace.json'), 'utf8'));
const kinds = target === 'all' ? Object.keys(AGENT_SPECS) : [target];

if (action === 'start') {
  const result = kinds.map((kind) => startAgent(kind, workspace));
  console.log(JSON.stringify(result, null, 2));
} else if (action === 'stop') {
  const result = kinds.map((kind) => stopAgent(kind));
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(JSON.stringify(listAgentStatus(), null, 2));
}
