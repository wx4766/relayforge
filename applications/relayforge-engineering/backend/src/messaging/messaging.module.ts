import { Module } from '@nestjs/common';
import { AnnouncementsController } from './announcements.controller';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';
import { MessageSchemaRegistry } from './schema-registry.service';

@Module({
  controllers: [MessagesController, AnnouncementsController],
  providers: [MessagesService, MessageSchemaRegistry],
  exports: [MessageSchemaRegistry],
})
export class MessagingModule {}
