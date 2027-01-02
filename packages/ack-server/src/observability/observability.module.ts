import { Global, Module } from '@nestjs/common';
import { ObservabilityService } from './observability.service';

/**
 * Global observability wiring. The modules that emit spans/metrics import the
 * standalone helpers directly; this module guarantees the DB-backed gauges are
 * bound and the SDK is flushed on shutdown.
 */
@Global()
@Module({
  providers: [ObservabilityService],
  exports: [ObservabilityService],
})
export class ObservabilityModule {}
