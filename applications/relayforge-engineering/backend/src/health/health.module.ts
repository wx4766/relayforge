import { Module } from '@nestjs/common';
import { StorageModule } from '../artifacts/storage/storage.module';
import { PatchesModule } from '../patches/patches.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [StorageModule, PatchesModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
