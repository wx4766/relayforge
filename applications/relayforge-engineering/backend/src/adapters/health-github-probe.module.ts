import { Global, Module } from '@nestjs/common';
import { HEALTH_GITHUB_PROBE } from '@relayforge/ack-server';
import { GitHubService } from '../patches/github/github.service';
import { PatchesModule } from '../patches/patches.module';

/**
 * Host-side binding of the optional GitHub health probe (ADR-0022 §3).
 * Keeps the engineering domain's GitHub integration out of `ack-server` while
 * preserving the exact `/health/dependencies` response in this Host.
 */
@Global()
@Module({
  imports: [PatchesModule],
  providers: [{ provide: HEALTH_GITHUB_PROBE, useExisting: GitHubService }],
  exports: [HEALTH_GITHUB_PROBE],
})
export class HealthGitHubProbeModule {}
