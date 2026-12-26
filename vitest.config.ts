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
      '@relayforge/ack-api': fromRoot('./packages/ack-api/src/index.ts'),
      '@relayforge/ack-sdk': fromRoot('./packages/ack-sdk/src/index.ts'),
      '@relayforge/ack-adapters': fromRoot('./packages/ack-adapters/src/index.ts'),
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
      'tests/unit/**/*.test.ts',
      'tests/contract/**/*.test.ts',
      'tests/integration/**/*.test.ts',
      'tests/security/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 15_000,
  },
});
