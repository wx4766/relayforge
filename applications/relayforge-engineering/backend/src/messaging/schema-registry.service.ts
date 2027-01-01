import { Injectable } from '@nestjs/common';
import { ACK_MESSAGE_SCHEMA_DEFAULT_VERSION, ACK_MESSAGE_SCHEMAS } from '@relayforge/ack-core';
import { SchemaRegistry } from '@relayforge/ack-runtime';

export interface MessageSchemaSummary {
  schema: string;
  version: string;
  description: string;
}

export interface MessageSchemaDefinition extends MessageSchemaSummary {
  /** Returns a list of human-readable issues; empty means valid. */
  validate(payload: Record<string, unknown>): string[];
}

export const TEXT_MESSAGE_MAX_LENGTH = 4000;

/** Built-in validator for `ack.message.text` v1.0. */
export function validateTextPayload(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  const text = payload.text;
  if (typeof text !== 'string' || text.trim().length === 0) {
    issues.push('payload.text must be a non-empty string');
  } else if (text.length > TEXT_MESSAGE_MAX_LENGTH) {
    issues.push(`payload.text must be at most ${TEXT_MESSAGE_MAX_LENGTH} characters`);
  }
  return issues;
}

/**
 * Message Schema Registry (M2-04, docs/architecture/05 §5; RF-019 runtime extraction).
 *
 * ACK ships only generic schemas; domain packs register versioned payload
 * validators at build/deploy time via `register()`. Persisted messages keep
 * the schema key and version they were sent with; a message that references
 * an unregistered schema is either stored opaquely (flagged
 * `schemaRegistered=false`, audit `message.schema.unrecognized`) or rejected,
 * depending on `MESSAGE_UNKNOWN_SCHEMA_POLICY` — it never triggers an
 * unregistered domain handler.
 *
 * Registry mechanics come from `@relayforge/ack-runtime`; this class installs
 * the built-in generic text schema.
 */
@Injectable()
export class MessageSchemaRegistry extends SchemaRegistry<MessageSchemaDefinition> {
  constructor() {
    super();
    this.register({
      schema: ACK_MESSAGE_SCHEMAS.TEXT,
      version: ACK_MESSAGE_SCHEMA_DEFAULT_VERSION,
      description: 'Free-text collaboration message carrying payload.text.',
      validate: validateTextPayload,
    });
  }
}
