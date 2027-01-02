import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module';
import { AnnouncementsController } from './announcements.controller';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';
import { MessageSchemaRegistry } from './schema-registry.service';

@Module({
  imports: [DeliveryModule],
  controllers: [MessagesController, AnnouncementsController],
  providers: [MessagesService, MessageSchemaRegistry],
  exports: [MessageSchemaRegistry],
})
export class MessagingModule {}
