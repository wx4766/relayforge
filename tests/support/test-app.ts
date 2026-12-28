import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../applications/relayforge-engineering/backend/src/app.module';
import { configureApp } from '../../applications/relayforge-engineering/backend/src/app.setup';

export interface TestProviderOverride {
  provide: unknown;
  useValue: unknown;
}

/** Boots the real Nest application pipeline (prefix, filter, pipes, guard) in-process. */
export async function createTestApp(
  overrides: TestProviderOverride[] = [],
): Promise<INestApplication> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of overrides) {
    builder = builder.overrideProvider(override.provide as never).useValue(override.useValue);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();
  return app;
}
