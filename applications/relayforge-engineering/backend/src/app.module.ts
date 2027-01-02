import { Module } from '@nestjs/common';
import { AckServerModule } from '@relayforge/ack-server';
import { DefectsModule } from './defects/defects.module';
import { HealthGitHubProbeModule } from './adapters/health-github-probe.module';
import { OpsModule } from './ops/ops.module';
import { PatchesModule } from './patches/patches.module';

/** Engineering Pack Host: generic ACK runtime + domain-owned modules (ADR-0022). */
@Module({
  imports: [
    AckServerModule.forRoot(),
    DefectsModule,
    PatchesModule,
    OpsModule,
    HealthGitHubProbeModule,
  ],
})
export class AppModule {}
