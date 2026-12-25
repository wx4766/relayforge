import type { INestApplication } from '@nestjs/common';
import { ACK_API_PREFIX } from '@relayforge/ack-api';
import { requestIdMiddleware } from './common/request-id.middleware';

/** Shared HTTP pipeline configuration used by main.ts and in-process tests. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(ACK_API_PREFIX);
  app.use(requestIdMiddleware);
  app.enableShutdownHooks();
  return app;
}
