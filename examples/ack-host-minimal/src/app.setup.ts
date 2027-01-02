import type { INestApplication } from '@nestjs/common';
import { configureAckServerApp } from '@relayforge/ack-server';

/** HTTP pipeline for the minimal host (prefix, request id, filters, validation, shutdown hooks). */
export function configureApp(app: INestApplication): INestApplication {
  return configureAckServerApp(app);
}
