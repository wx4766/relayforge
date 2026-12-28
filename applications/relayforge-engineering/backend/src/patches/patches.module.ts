import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import {
  ENGINEERING_PATCH_MESSAGE_SCHEMAS,
  type EngineeringMessageSchema,
} from '@relayforge/engineering-domain';
import { DeliveryModule } from '../delivery/delivery.module';
import { MessageSchemaRegistry } from '../messaging/schema-registry.service';
import { MessagingModule } from '../messaging/messaging.module';
import { StorageModule } from '../artifacts/storage/storage.module';
import { GitHubWebhookController } from './github-webhook.controller';
import { GithubWebhookService } from './github-webhook.service';
import { GITHUB_CONFIG, loadGitHubIntegrationConfig } from './github/github.config';
import { GitHubService } from './github/github.service';
import { MergeAuthorizationService } from './merge-authorization.service';
import { PatchesController } from './patches.controller';
import { PatchesService } from './patches.service';

@Injectable()
export class EngineeringPatchSchemaRegistrar implements OnModuleInit {
  constructor(private readonly registry: MessageSchemaRegistry) {}

  onModuleInit(): void {
    for (const definition of ENGINEERING_PATCH_MESSAGE_SCHEMAS) {
      if (!this.registry.has(definition.schema, definition.version)) {
        this.registry.register(definition as EngineeringMessageSchema);
      }
    }
  }
}

@Module({
  imports: [MessagingModule, DeliveryModule, StorageModule],
  controllers: [PatchesController, GitHubWebhookController],
  providers: [
    PatchesService,
    MergeAuthorizationService,
    GithubWebhookService,
    EngineeringPatchSchemaRegistrar,
    GitHubService,
    {
      provide: GITHUB_CONFIG,
      useFactory: () => loadGitHubIntegrationConfig(),
    },
  ],
  exports: [PatchesService, MergeAuthorizationService, GitHubService],
})
export class PatchesModule {}
