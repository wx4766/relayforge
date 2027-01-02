import { Module } from '@nestjs/common';
import { IdempotencyService } from '../common/idempotency.service';
import { AgentsInboxController } from './agents-inbox.controller';
import { PrismaDeliverySink, DELIVERY_SINK } from './delivery-sink';
import { DeliveryService } from './delivery.service';
import { InboxService } from './inbox.service';
import { MessageDeliveriesController } from './message-deliveries.controller';
import { OutboxService } from './outbox.service';

@Module({
  controllers: [AgentsInboxController, MessageDeliveriesController],
  providers: [
    OutboxService,
    IdempotencyService,
    DeliveryService,
    InboxService,
    { provide: DELIVERY_SINK, useClass: PrismaDeliverySink },
  ],
  exports: [OutboxService, IdempotencyService, DeliveryService, InboxService],
})
export class DeliveryModule {}
