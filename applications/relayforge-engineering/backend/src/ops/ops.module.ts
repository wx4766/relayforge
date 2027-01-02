import { Module } from '@nestjs/common';
import { AuditModule } from '@relayforge/ack-server';
import { IdempotencyService } from '@relayforge/ack-server';
import { PolicyModule } from '@relayforge/ack-server';
import { PrismaModule } from '@relayforge/ack-server';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';

@Module({
  imports: [PrismaModule, PolicyModule, AuditModule],
  controllers: [OpsController],
  providers: [OpsService, IdempotencyService],
})
export class OpsModule {}
