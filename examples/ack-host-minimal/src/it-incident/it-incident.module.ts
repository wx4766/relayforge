import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { MessageSchemaRegistry, MessagingModule } from '@relayforge/ack-server';
import {
  IT_INCIDENT_DOMAIN_PERMISSIONS,
  registerItIncidentPack,
  type ItIncidentRegistrationSummary,
} from '@relayforge/it-incident-pack';

/**
 * Registers the IT Incident Domain Pack's versioned message schemas on the ACK
 * `MessageSchemaRegistry` at host startup (RF-018 / ADR-0022 §4).
 *
 * The pack declares zero domain permissions (`IT_INCIDENT_DOMAIN_PERMISSIONS`
 * is empty), so the host adds no authorization rules and reuses ACK Core's
 * default-deny policy, roles and audit surfaces unchanged.
 */
@Injectable()
export class ItIncidentPackRegistrar implements OnModuleInit {
  /** Domain-owned permission keys contributed by the pack (intentionally none). */
  readonly domainPermissions = IT_INCIDENT_DOMAIN_PERMISSIONS;
  private summary: ItIncidentRegistrationSummary = { registered: 0, skipped: 0 };

  constructor(private readonly schemas: MessageSchemaRegistry) {}

  onModuleInit(): void {
    this.summary = registerItIncidentPack(this.schemas);
  }

  registration(): ItIncidentRegistrationSummary {
    return this.summary;
  }
}

@Module({
  imports: [MessagingModule],
  providers: [ItIncidentPackRegistrar],
  exports: [ItIncidentPackRegistrar],
})
export class ItIncidentModule {}
