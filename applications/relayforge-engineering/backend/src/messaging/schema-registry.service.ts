import { Injectable } from '@nestjs/common';
import { ACK_MESSAGE_SCHEMA_DEFAULT_VERSION, ACK_MESSAGE_SCHEMAS } from '@relayforge/ack-core';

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
 * Message Schema Registry (M2-04, docs/architecture/05 §5).
 *
 * ACK ships only generic schemas; domain packs register versioned payload
 * validators at build/deploy time via `register()`. Persisted messages keep
 * the schema key and version they were sent with; a message that references
 * an unregistered schema is either stored opaquely (flagged
 * `schemaRegistered=false`, audit `message.schema.unrecognized`) or rejected,
 * depending on `MESSAGE_UNKNOWN_SCHEMA_POLICY` — it never triggers an
 * unregistered domain handler.
 */
@Injectable()
export class MessageSchemaRegistry {
  private readonly definitions = new Map<string, MessageSchemaDefinition>();

  constructor() {
    this.register({
      schema: ACK_MESSAGE_SCHEMAS.TEXT,
      version: ACK_MESSAGE_SCHEMA_DEFAULT_VERSION,
      description: 'Free-text collaboration message carrying payload.text.',
      validate: validateTextPayload,
    });
  }

  private static key(schema: string, version: string): string {
    return `${schema}@${version}`;
  }

  register(definition: MessageSchemaDefinition): void {
    const key = MessageSchemaRegistry.key(definition.schema, definition.version);
    if (this.definitions.has(key)) {
      throw new Error(`Message schema already registered: ${key}`);
    }
    this.definitions.set(key, definition);
  }

  resolve(schema: string, version: string): MessageSchemaDefinition | null {
    return this.definitions.get(MessageSchemaRegistry.key(schema, version)) ?? null;
  }

  has(schema: string, version: string): boolean {
    return this.definitions.has(MessageSchemaRegistry.key(schema, version));
  }

  list(): MessageSchemaSummary[] {
    return [...this.definitions.values()]
      .map(({ schema, version, description }) => ({ schema, version, description }))
      .sort((left, right) =>
        left.schema === right.schema
          ? left.version.localeCompare(right.version)
          : left.schema.localeCompare(right.schema),
      );
  }
}
