import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IdempotencyService } from '../common/idempotency.service';
import { PolicyModule } from '../policy/policy.module';
import { PrismaModule } from '../prisma/prisma.module';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';

@Module({
  imports: [PrismaModule, PolicyModule, AuditModule],
  controllers: [OpsController],
  providers: [OpsService, IdempotencyService],
})
export class OpsModule {}
