import { Module } from '@nestjs/common';
import { ArtifactsController } from './artifacts.controller';
import { ArtifactsService } from './artifacts.service';
import { DeliveryModule } from '../delivery/delivery.module';
import { StorageModule } from './storage/storage.module';

@Module({
  imports: [StorageModule, DeliveryModule],
  controllers: [ArtifactsController],
  providers: [ArtifactsService],
  exports: [ArtifactsService],
})
export class ArtifactsModule {}
