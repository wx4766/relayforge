import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_PATTERN,
  IDEMPOTENCY_RECORD_TTL_SECONDS,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { createHash } from 'node:crypto';
import { apiError } from './api-error';
import type { AuthenticatedPrincipal } from './auth-principal';
import { PrismaService } from '../prisma/prisma.service';

/** Deterministic JSON serialization so key order in the request body is irrelevant. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

export interface IdempotentExecution<T> {
  actor: AuthenticatedPrincipal;
  /** Logical operation identifier, e.g. `POST /projects/:projectId/...`. */
  scope: string;
  key: string | null;
  requestHash: string;
  responseStatus: number;
  handler: (tx: Prisma.TransactionClient) => Promise<{ result: T; response: unknown }>;
}

/**
 * Idempotency-Key support (ADR-0010 / ADR-0016, M3-01).
 *
 * The record is written in the same transaction as the business mutation, so a
 * crash can never persist a side effect without its idempotency record or vice
 * versa. Concurrent duplicates race on the unique key: the loser's transaction
 * rolls back and replays the winner's stored response.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  normalizeKey(raw: string | undefined | null): string | null {
    if (raw === undefined || raw === null) return null;
    const key = raw.trim();
    if (key.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Idempotency-Key must not be blank',
      );
    }
    if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `Idempotency-Key must be 1..${IDEMPOTENCY_KEY_MAX_LENGTH} characters of [A-Za-z0-9._:-]`,
      );
    }
    return key;
  }

  hashRequest(value: unknown): string {
    return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
  }

  private isIdempotencyUniqueViolation(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      return false;
    }
    const target = error.meta?.target;
    const text = Array.isArray(target) ? target.join(',') : String(target ?? '');
    return (
      text.includes('idempotency_records') ||
      (text.includes('principal_id') && text.includes('scope') && text.includes('key'))
    );
  }

  private async replay<T>(
    actor: AuthenticatedPrincipal,
    scope: string,
    key: string,
    requestHash: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{ found: false } | { found: true; result: T }> {
    const existing = await client.idempotencyRecord.findUnique({
      where: { principalId_scope_key: { principalId: actor.principalId, scope, key } },
    });
    if (!existing) return { found: false };
    if (existing.expiresAt && existing.expiresAt.getTime() <= Date.now()) {
      // Expired keys are treated as unused; delete so a fresh record can be created.
      await client.idempotencyRecord.deleteMany({ where: { id: existing.id } });
      return { found: false };
    }
    if (existing.requestHash !== requestHash) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Idempotency-Key was reused with a different request',
      );
    }
    return { found: true, result: existing.responseBody as unknown as T };
  }

  async execute<T>(input: IdempotentExecution<T>): Promise<T> {
    if (!input.key) {
      const { result } = await this.prisma.$transaction((tx) => input.handler(tx));
      return result;
    }
    const key = input.key;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await this.replay<T>(input.actor, input.scope, key, input.requestHash, tx);
        if (existing.found) return existing.result;
        const { result, response } = await input.handler(tx);
        await tx.idempotencyRecord.create({
          data: {
            principalId: input.actor.principalId,
            scope: input.scope,
            key,
            requestHash: input.requestHash,
            responseStatus: input.responseStatus,
            responseBody: response as Prisma.InputJsonValue,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_RECORD_TTL_SECONDS * 1000),
          },
        });
        return result;
      });
    } catch (error) {
      if (this.isIdempotencyUniqueViolation(error)) {
        const existing = await this.replay<T>(input.actor, input.scope, key, input.requestHash);
        if (existing.found) return existing.result;
      }
      throw error;
    }
  }
}
