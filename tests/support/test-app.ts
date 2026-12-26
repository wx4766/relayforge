import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../applications/relayforge-engineering/backend/src/app.module';
import { configureApp } from '../../applications/relayforge-engineering/backend/src/app.setup';

/** Boots the real Nest application pipeline (prefix, filter, pipes, guard) in-process. */
export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}
