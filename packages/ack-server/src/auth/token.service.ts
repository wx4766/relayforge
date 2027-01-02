import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';
import type { PrincipalKind } from '@relayforge/ack-core';
import { loadAuthConfig } from './auth.config';

const ISSUER = 'relayforge';
const AUDIENCE = 'relayforge-api';
const ALGORITHM = 'HS256';

export type TokenFailureReason = 'TOKEN_EXPIRED' | 'TOKEN_INVALID';

export class TokenVerificationError extends Error {
  constructor(readonly reason: TokenFailureReason) {
    super(reason);
    this.name = 'TokenVerificationError';
  }
}

export interface AccessTokenClaims {
  principalId: string;
  kind: PrincipalKind;
  tokenVersion: number;
  registrationId: string | null;
}

export interface SignedAccessToken {
  token: string;
  expiresIn: number;
  expiresAt: string;
}

/** Short-lived HS256 JWT access tokens (ADR-0007). */
@Injectable()
export class TokenService {
  private readonly key: Uint8Array;
  readonly accessTokenTtlSeconds: number;

  constructor() {
    const config = loadAuthConfig();
    this.key = new TextEncoder().encode(config.jwtSecret);
    this.accessTokenTtlSeconds = config.accessTokenTtlSeconds;
  }

  async signAccessToken(
    claims: AccessTokenClaims,
    options?: { ttlSeconds?: number },
  ): Promise<SignedAccessToken> {
    const ttlSeconds = options?.ttlSeconds ?? this.accessTokenTtlSeconds;
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + ttlSeconds;
    const payload: Record<string, unknown> = {
      kind: claims.kind,
      tv: claims.tokenVersion,
    };
    if (claims.registrationId) payload.reg = claims.registrationId;
    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(claims.principalId)
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(expiresAt)
      .sign(this.key);
    return { token, expiresIn: ttlSeconds, expiresAt: new Date(expiresAt * 1000).toISOString() };
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: [ALGORITHM],
      });
      const { sub, kind, tv, reg } = payload as Record<string, unknown>;
      if (
        typeof sub !== 'string' ||
        (kind !== 'HUMAN' && kind !== 'AGENT') ||
        typeof tv !== 'number'
      ) {
        throw new TokenVerificationError('TOKEN_INVALID');
      }
      return {
        principalId: sub,
        kind,
        tokenVersion: tv,
        registrationId: typeof reg === 'string' ? reg : null,
      };
    } catch (error) {
      if (error instanceof errors.JWTExpired) {
        throw new TokenVerificationError('TOKEN_EXPIRED');
      }
      if (error instanceof TokenVerificationError) throw error;
      throw new TokenVerificationError('TOKEN_INVALID');
    }
  }
}
