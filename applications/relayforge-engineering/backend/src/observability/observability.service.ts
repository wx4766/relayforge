import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { getInstruments, setMetricsPrismaSource } from './metrics';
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
    // Register every instrument (and its DB-backed gauge callbacks) at boot so
    // metrics are exported even before the first request or worker event.
    getInstruments();
  }

  async onApplicationShutdown(): Promise<void> {
    setMetricsPrismaSource(undefined);
    await shutdownTelemetry();
  }
}
