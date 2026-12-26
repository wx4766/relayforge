import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadLocalEnv } from './env';
import { DeliveryService } from './delivery/delivery.service';

/**
 * Outbox Dispatcher / delivery worker (M3-01 / M3-02 / M3-04, ADR-0004/0005).
 * Reuses the same Nest application context and database as the API process, so
 * it honours the same module boundaries and can run as a separate container.
 */
async function bootstrap(): Promise<void> {
  loadLocalEnv();
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  const delivery = app.get(DeliveryService);
  const pollIntervalMs = Math.max(100, Number(process.env.WORKER_POLL_INTERVAL_MS ?? 1000) || 1000);
  const workerId = process.env.WORKER_ID ?? `worker-${process.pid}`;
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  logger.log(`Delivery worker started (id=${workerId}, interval=${pollIntervalMs}ms)`);
  try {
    while (!stopping) {
      try {
        const summary = await delivery.runOnce({ workerId });
        if (
          summary.eventsProcessed > 0 ||
          summary.eventsFailed > 0 ||
          summary.deliveriesProcessed > 0 ||
          summary.deliveriesFailed > 0
        ) {
          logger.log(
            `dispatch events=${summary.eventsProcessed}/${summary.eventsClaimed} deliveries=${summary.deliveriesProcessed} failed=${summary.eventsFailed}/${summary.deliveriesFailed}`,
          );
        }
      } catch (error) {
        logger.error('Dispatch cycle failed', error instanceof Error ? error.stack : String(error));
      }
      if (stopping) break;
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  } finally {
    await app.close();
    logger.log('Delivery worker stopped');
  }
}

void bootstrap();
