import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import {
  ENGINEERING_DEFECT_MESSAGE_SCHEMAS,
  type EngineeringMessageSchema,
} from '@relayforge/engineering-domain';
import { DeliveryModule } from '../delivery/delivery.module';
import { MessageSchemaRegistry } from '../messaging/schema-registry.service';
import { MessagingModule } from '../messaging/messaging.module';
import { DefectsController } from './defects.controller';
import { DefectsService } from './defects.service';

/**
 * Registers the Engineering Pack domain message schemas at startup (M6-02 /
 * ADR-0020). Called once per application context; the registry is per-process.
 */
@Injectable()
export class EngineeringSchemaRegistrar implements OnModuleInit {
  constructor(private readonly registry: MessageSchemaRegistry) {}

  onModuleInit(): void {
    for (const definition of ENGINEERING_DEFECT_MESSAGE_SCHEMAS) {
      if (!this.registry.has(definition.schema, definition.version)) {
        this.registry.register(definition as EngineeringMessageSchema);
      }
    }
  }
}

@Module({
  imports: [MessagingModule, DeliveryModule],
  controllers: [DefectsController],
  providers: [DefectsService, EngineeringSchemaRegistrar],
  exports: [DefectsService, EngineeringSchemaRegistrar],
})
export class DefectsModule {}
