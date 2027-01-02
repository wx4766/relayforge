import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  // NestJS dependency injection relies on emitDecoratorMetadata, which esbuild
  // does not emit; SWC provides decorator metadata for in-process app tests.
  plugins: [swc.vite()],
  resolve: {
    alias: {
      '@relayforge/ack-core': fromRoot('./packages/ack-core/src/index.ts'),
      '@relayforge/ack-runtime': fromRoot('./packages/ack-runtime/src/index.ts'),
      '@relayforge/ack-api': fromRoot('./packages/ack-api/src/index.ts'),
      '@relayforge/ack-sdk': fromRoot('./packages/ack-sdk/src/index.ts'),
      '@relayforge/ack-adapters': fromRoot('./packages/ack-adapters/src/index.ts'),
      '@relayforge/ack-server': fromRoot('./packages/ack-server/src'),
      '@relayforge/it-incident-pack': fromRoot('./domain-packs/it-incident/index.ts'),
      '@relayforge/engineering-domain': fromRoot(
        './applications/relayforge-engineering/domain/src/index.ts',
      ),
      '@relayforge/engineering-integrations': fromRoot(
        './applications/relayforge-engineering/integrations/src/index.ts',
      ),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    fileParallelism: false,
    include: [
      'packages/*/src/**/*.test.ts',
      'applications/*/*/src/**/*.test.ts',
      'applications/*/*/src/**/*.test.tsx',
      'tests/unit/**/*.test.ts',
      'tests/contract/**/*.test.ts',
      'tests/integration/**/*.test.ts',
      'tests/security/**/*.test.ts',
      'tests/reliability/**/*.test.ts',
      'tests/eval/**/*.test.ts',
      'tests/e2e/**/*.test.ts',
      'examples/*/test/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: './coverage',
      include: [
        'packages/*/src/**/*.ts',
        'applications/*/backend/src/**/*.ts',
        'applications/*/domain/src/**/*.ts',
        'applications/*/integrations/src/**/*.ts',
        'domain-packs/*/**/*.ts',
        'examples/*/src/**/*.ts',
      ],
      exclude: [
        '**/*.test.ts',
        '**/dist/**',
        '**/generated/**',
        '**/node_modules/**',
        '**/*.d.ts',
        '**/src/main.ts',
        '**/src/worker.ts',
        'examples/*/src/cli/**',
        'tests/**',
      ],
      // Baseline recorded on a migrated TEST_DATABASE_URL (Phase 2 console:
      // 44 files / 238 tests): lines 92.62%, statements 91.33%, functions
      // 97.06%, branches 81.52%; domain lines 95.0%, defects lines 98.3%.
      // Thresholds sit just below baseline so regressions fail.
      thresholds: {
        lines: 90,
        statements: 89,
        functions: 95,
        branches: 78,
        'packages/ack-core/src/**': { lines: 97, statements: 97 },
        'packages/ack-server/src/work/**': {
          lines: 92,
          statements: 91,
          functions: 98,
          branches: 78,
        },
        'packages/ack-server/src/policy/**': {
          lines: 94,
          statements: 93,
          functions: 98,
          branches: 88,
        },
        'packages/ack-server/src/messaging/**': {
          lines: 95,
          statements: 94,
          functions: 98,
          branches: 90,
        },
        'packages/ack-server/src/delivery/**': {
          lines: 84,
          statements: 81,
          functions: 91,
          branches: 69,
        },
        'packages/ack-server/src/artifacts/**': {
          lines: 89,
          statements: 86,
          functions: 94,
          branches: 74,
        },
        'applications/*/backend/src/defects/**': {
          lines: 97,
          statements: 97,
          functions: 98,
          branches: 86,
        },
        'applications/*/domain/src/**': {
          lines: 94,
          statements: 94,
          functions: 98,
          branches: 90,
        },
      },
    },
  },
});
