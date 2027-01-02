import { Module } from '@nestjs/common';
import { AckServerModule } from '@relayforge/ack-server';
import { ItIncidentModule } from './it-incident/it-incident.module';

/**
 * Minimal independent ACK Host (ADR-0022 E3).
 *
 * Composes the generic ACK runtime with the IT Incident Domain Pack. It never
 * imports the Engineering Backend or its Domain Pack; the architectural gate
 * R10 enforces this boundary.
 */
@Module({
  imports: [AckServerModule.forRoot({ imports: [ItIncidentModule] })],
})
export class AppModule {}
