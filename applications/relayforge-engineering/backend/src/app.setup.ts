import { configureAckServerApp } from '@relayforge/ack-server';
import type { INestApplication } from '@nestjs/common';

/** Backward-compatible alias for the Host HTTP pipeline (ADR-0022 E2-A). */
export function configureApp(app: INestApplication): INestApplication {
  return configureAckServerApp(app);
}
