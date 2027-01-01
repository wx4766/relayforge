#!/usr/bin/env node
/**
 * Synthetic fixture repository generator for the local pilot (E4 substitute).
 *
 * Each case gets its own tiny git repository with:
 *   - `main`: buggy implementation plus a failing `node --test` suite
 *   - `fix`:  a minimal correct fix (head SHA is the PatchProposal headSha)
 *   - for `discount-rounding`: `fix-bad`, a plausible but wrong fix whose tests
 *     fail and therefore drive the rework path via a real FAILED verification.
 *
 * The patch artifacts produced by the Development Agent are real unified diffs
 * (`git diff main fix`) and are actually applied and tested by the Verification
 * Agent in a clean clone.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES = {
  'checkout-null-order': {
    module: 'checkout.mjs',
    buggy: `export function submitCheckout(cart) {
  return {
    ok: true,
    orderId: cart.order.id,
    total: cart.items.reduce((sum, item) => sum + item.priceCents * item.qty, 0),
  };
}
`,
    fixed: `export function submitCheckout(cart) {
  if (!cart || !cart.order) {
    return { ok: false, error: 'INVALID_CART' };
  }
  return {
    ok: true,
    orderId: cart.order.id,
    total: cart.items.reduce((sum, item) => sum + item.priceCents * item.qty, 0),
  };
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { submitCheckout } from '../src/checkout.mjs';

test('rejects a cart without an order instead of throwing', () => {
  assert.deepEqual(submitCheckout({ items: [] }), { ok: false, error: 'INVALID_CART' });
});

test('computes the order total for a valid cart', () => {
  const result = submitCheckout({
    order: { id: 'order-1001' },
    items: [
      { priceCents: 500, qty: 2 },
      { priceCents: 250, qty: 1 },
    ],
  });
  assert.deepEqual(result, { ok: true, orderId: 'order-1001', total: 1250 });
});
`,
    trigger:
      'POST /checkout/submit returned 500 TypeError: Cannot read properties of undefined (reading "order")',
  },
  'discount-rounding': {
    module: 'pricing.mjs',
    buggy: `export function applyDiscount(cents, percent) {
  return Math.floor((cents * (100 - percent)) / 100);
}
`,
    fixed: `export function applyDiscount(cents, percent) {
  return Math.round((cents * (100 - percent)) / 100);
}
`,
    badFix: `export function applyDiscount(cents, percent) {
  return Math.floor((cents * (100 - percent) + 100) / 100);
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDiscount } from '../src/pricing.mjs';

test('rounds 10% off 22.21 to 19.99', () => {
  assert.equal(applyDiscount(2221, 10), 1999);
});

test('rounds 10% off 22.20 to 19.98', () => {
  assert.equal(applyDiscount(2220, 10), 1998);
});

test('keeps the amount for a zero percent discount', () => {
  assert.equal(applyDiscount(1999, 0), 1999);
});
`,
    trigger: 'Discount of 10% on ¥22.21 is charged as ¥19.98 (one cent too low)',
  },
  'timezone-format': {
    module: 'format.mjs',
    buggy: `export function formatUtcDateTime(iso) {
  const date = new Date(iso);
  return \`\${date.getUTCFullYear()}-\${date.getUTCMonth() + 1}-\${date.getUTCDate()} \${date.getUTCHours()}:\${date.getUTCMinutes()}\`;
}
`,
    fixed: `export function formatUtcDateTime(iso) {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return \`\${date.getUTCFullYear()}-\${pad(date.getUTCMonth() + 1)}-\${pad(date.getUTCDate())} \${pad(date.getUTCHours())}:\${pad(date.getUTCMinutes())}\`;
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUtcDateTime } from '../src/format.mjs';

test('pads month, day, hour and minute', () => {
  assert.equal(formatUtcDateTime('2027-01-01T00:05:00Z'), '2027-01-01 00:05');
});

test('handles the last minute of the previous year', () => {
  assert.equal(formatUtcDateTime('2026-12-31T23:59:00Z'), '2026-12-31 23:59');
});
`,
    trigger: 'Settlement timestamp is rendered as 2027-1-1 0:5 instead of an ISO-like UTC value',
  },
  'stock-overflow': {
    module: 'inventory.mjs',
    buggy: `export function reserveStock(stock, wanted) {
  return stock - wanted;
}
`,
    fixed: `export function reserveStock(stock, wanted) {
  if (wanted > stock) {
    throw new RangeError('INSUFFICIENT_STOCK');
  }
  return stock - wanted;
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveStock } from '../src/inventory.mjs';

test('refuses to reserve more than available', () => {
  assert.throws(() => reserveStock(3, 5), /INSUFFICIENT_STOCK/);
});

test('reserves stock when available', () => {
  assert.equal(reserveStock(5, 2), 3);
});
`,
    trigger: 'Inventory can be reserved into negative stock when quantity exceeds availability',
  },
  'currency-symbol': {
    module: 'money.mjs',
    buggy: `export function formatCny(cents) {
  return \`$\${(cents / 100).toFixed(2)}\`;
}
`,
    fixed: `export function formatCny(cents) {
  const sign = cents < 0 ? '-' : '';
  return \`\${sign}¥\${(Math.abs(cents) / 100).toFixed(2)}\`;
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCny } from '../src/money.mjs';

test('formats positive amounts with the yuan symbol', () => {
  assert.equal(formatCny(1234), '¥12.34');
});

test('places the minus sign before the yuan symbol', () => {
  assert.equal(formatCny(-50), '-¥0.50');
});
`,
    trigger: 'Receipt shows $ instead of ¥ for CNY amounts and misplaces negative sign',
  },
  'pagination-offbyone': {
    module: 'pagination.mjs',
    buggy: `export function pageSlice(items, page, size) {
  return items.slice((page - 1) * size, page * size - 1);
}
`,
    fixed: `export function pageSlice(items, page, size) {
  return items.slice((page - 1) * size, page * size);
}
`,
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { pageSlice } from '../src/pagination.mjs';

test('returns the requested page size', () => {
  assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 1, 2), [1, 2]);
});

test('returns the trailing partial page without dropping items', () => {
  assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 3, 2), [5]);
});
`,
    trigger: 'The last item of every result page is missing (page size off by one)',
  },
};

export const BUG_IDS = Object.keys(FIXTURES);

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Pilot Fixture',
      GIT_AUTHOR_EMAIL: 'pilot-fixture@relayforge.local',
      GIT_COMMITTER_NAME: 'Pilot Fixture',
      GIT_COMMITTER_EMAIL: 'pilot-fixture@relayforge.local',
    },
  }).trim();
}

export function createCaseFixture(caseKey, bug) {
  const spec = FIXTURES[bug];
  if (!spec) throw new Error(`unknown fixture bug: ${bug}`);
  const dir = join(process.cwd(), '.demo/pilot/fixture/cases', caseKey);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify(
      {
        name: `pilot-fixture-${bug}`,
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: { test: 'node --test' },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dir, 'README.md'),
    `# Pilot fixture: ${bug}\n\nSynthetic repository for the RelayForge Phase 7 local pilot (${caseKey}).\nContains one intentional defect on \`main\` and a minimal fix on \`fix\`.\n`,
  );
  writeFileSync(join(dir, 'src', spec.module), spec.buggy);
  writeFileSync(join(dir, 'test', `${bug}.test.mjs`), spec.test);

  execFileSync('git', ['init', '--quiet', '-b', 'main', dir], { encoding: 'utf8' });
  git(dir, ['config', 'user.email', 'pilot-fixture@relayforge.local']);
  git(dir, ['config', 'user.name', 'Pilot Fixture']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '--quiet', '-m', `base: reproduce ${bug}`]);
  const baseSha = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['checkout', '--quiet', '-b', 'fix']);
  writeFileSync(join(dir, 'src', spec.module), spec.fixed);
  git(dir, ['add', '.']);
  git(dir, ['commit', '--quiet', '-m', `fix: resolve ${bug}`]);
  const headSha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '--quiet', 'main']);

  let badHeadSha = null;
  if (spec.badFix) {
    git(dir, ['checkout', '--quiet', '-b', 'fix-bad']);
    writeFileSync(join(dir, 'src', spec.module), spec.badFix);
    git(dir, ['add', '.']);
    git(dir, ['commit', '--quiet', '-m', `fix: incorrect attempt for ${bug}`]);
    badHeadSha = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['checkout', '--quiet', 'main']);
  }
  return { dir, baseSha, headSha, badHeadSha, trigger: spec.trigger };
}

if (process.argv[2] === '--standalone') {
  for (const bug of BUG_IDS) {
    const result = createCaseFixture(`FIXTURE-${bug}`, bug);
    console.log(JSON.stringify({ bug, baseSha: result.baseSha, headSha: result.headSha }));
  }
}
