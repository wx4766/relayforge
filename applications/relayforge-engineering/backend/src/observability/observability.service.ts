import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { setMetricsPrismaSource } from './metrics';
import { shutdownTelemetry } from './telemetry';

/**
 * Observability lifecycle glue (RF-014):
 * - binds the DB-backed observable gauges (outbox backlog, inbox age, agent
 *   heartbeat age) to the application's Prisma client;
 * - flushes and shuts down the OpenTelemetry SDK on graceful application
 *   shutdown (Nest signal hooks / worker close).
 */
@Injectable()
export class ObservabilityService implements OnApplicationShutdown {
  constructor(prisma: PrismaService) {
    setMetricsPrismaSource(() => prisma);
  }

  async onApplicationShutdown(): Promise<void> {
    setMetricsPrismaSource(undefined);
    await shutdownTelemetry();
  }
}
