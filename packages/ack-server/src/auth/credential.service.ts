import { Injectable } from '@nestjs/common';
import type { CredentialType, Prisma } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';

export type DbClient = Prisma.TransactionClient;

export interface IssuedSecret {
  credentialId: string;
  secret: string;
}

export interface IssuedRefreshToken {
  credentialId: string;
  token: string;
  expiresIn: number;
  expiresAt: Date;
}

function toHex(buffer: Buffer): string {
  return buffer.toString('hex');
}

/** Creates and revokes credential rows; plaintext secrets only ever live in memory. */
@Injectable()
export class CredentialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
  ) {}

  sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  safeEqualHex(a: string, b: string): boolean {
    const left = Buffer.from(a, 'hex');
    const right = Buffer.from(b, 'hex');
    if (left.length === 0 || left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }

  async createPasswordCredential(db: DbClient, principalId: string, password: string) {
    const secretHash = await this.passwords.hash(password);
    return db.credential.create({
      data: { principalId, type: 'PASSWORD', secretHash, label: 'password' },
    });
  }

  /** Issues a new high-entropy agent secret; only its SHA-256 hash is stored. */
  async issueAgentSecret(db: DbClient, principalId: string): Promise<IssuedSecret> {
    const secret = randomBytes(32).toString('base64url');
    const credential = await db.credential.create({
      data: {
        principalId,
        type: 'AGENT_SECRET',
        secretHash: this.sha256(secret),
        label: 'agent-secret',
      },
    });
    return { credentialId: credential.id, secret };
  }

  /** Issues an opaque refresh token; only its SHA-256 hash is stored. */
  async issueRefreshToken(
    db: DbClient,
    principalId: string,
    ttlSeconds: number,
  ): Promise<IssuedRefreshToken> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const credential = await db.credential.create({
      data: {
        principalId,
        type: 'REFRESH_TOKEN',
        secretHash: this.sha256(token),
        label: 'refresh-token',
        expiresAt,
      },
    });
    return { credentialId: credential.id, token, expiresIn: ttlSeconds, expiresAt };
  }

  async revokeCredentials(
    db: DbClient,
    principalId: string,
    options: { types?: CredentialType[]; reason: string; exceptCredentialId?: string },
  ): Promise<void> {
    await db.credential.updateMany({
      where: {
        principalId,
        status: 'ACTIVE',
        ...(options.types ? { type: { in: options.types } } : {}),
        ...(options.exceptCredentialId ? { id: { not: options.exceptCredentialId } } : {}),
      },
      data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: options.reason },
    });
  }

  /** Increments the principal token version, invalidating all issued access tokens. */
  async bumpTokenVersion(db: DbClient, principalId: string): Promise<number> {
    const updated = await db.principal.update({
      where: { id: principalId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    return updated.tokenVersion;
  }

  /** Runs a callback in a transaction, or reuses the provided client. */
  async inTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) => fn(tx));
  }
}

export { toHex };
