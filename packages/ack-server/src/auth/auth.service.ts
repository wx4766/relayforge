import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toPublicPrincipal, type PublicPrincipal } from '../common/serializers';
import type { Principal } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService, positiveEnv } from '../common/rate-limit.service';
import { loadAuthConfig, type AuthConfig } from './auth.config';
import { CredentialService } from './credential.service';
import { LoginThrottleService } from './login-throttle.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';
import type { AgentAuthDto, LoginDto, LogoutDto, RefreshDto } from './dto/auth.dto';

export interface TokenResponse {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresIn: number;
  principal: PublicPrincipal;
}

export interface AgentTokenResponse {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  principal: PublicPrincipal;
}

@Injectable()
export class AuthService {
  private readonly config: AuthConfig;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly passwords: PasswordService,
    private readonly credentials: CredentialService,
    private readonly throttle: LoginThrottleService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
  ) {
    this.config = loadAuthConfig();
  }

  async login(dto: LoginDto, ctx: RequestContext): Promise<TokenResponse> {
    const email = dto.email.trim().toLowerCase();
    if (await this.throttle.isLocked(email, ctx.clientIp)) {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        outcome: 'FAILURE',
        requestId: ctx.requestId,
        metadata: { reason: 'RATE_LIMITED' },
      });
      throw apiError(
        HttpStatus.TOO_MANY_REQUESTS,
        ERROR_CODES.TOO_MANY_REQUESTS,
        'Too many login attempts, try again later',
      );
    }

    const principal = await this.prisma.principal.findUnique({
      where: { email },
      include: {
        credentials: {
          where: { type: 'PASSWORD', status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    const credential = principal?.credentials[0];
    let verified = false;
    if (principal && principal.kind === 'HUMAN' && principal.status === 'ACTIVE' && credential) {
      verified = await this.passwords.verify(credential.secretHash, dto.password);
    } else {
      await this.passwords.verifyDummy(dto.password);
    }

    if (!verified || !principal || !credential) {
      await this.throttle.recordFailure(email, ctx.clientIp);
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        outcome: 'FAILURE',
        actorPrincipalId: principal?.id ?? null,
        actorKind: principal?.kind ?? null,
        requestId: ctx.requestId,
        metadata: { reason: 'INVALID_CREDENTIALS' },
      });
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid email or password',
      );
    }

    await this.throttle.reset(email);
    await this.prisma.credential.update({
      where: { id: credential.id },
      data: { lastUsedAt: new Date() },
    });
    await this.audit.record({
      action: AUDIT_ACTIONS.AUTH_LOGIN_SUCCEEDED,
      outcome: 'SUCCESS',
      actorPrincipalId: principal.id,
      actorKind: principal.kind,
      requestId: ctx.requestId,
      metadata: { method: 'password' },
    });
    return this.issueSession(principal);
  }

  private async issueSession(principal: Principal): Promise<TokenResponse> {
    const access = await this.tokens.signAccessToken({
      principalId: principal.id,
      kind: principal.kind,
      tokenVersion: principal.tokenVersion,
      registrationId: null,
    });
    const refresh = await this.credentials.issueRefreshToken(
      this.prisma,
      principal.id,
      this.config.refreshTokenTtlSeconds,
    );
    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: refresh.token,
      refreshTokenExpiresIn: refresh.expiresIn,
      principal: toPublicPrincipal(principal),
    };
  }

  async refresh(dto: RefreshDto, ctx: RequestContext): Promise<TokenResponse> {
    const hash = this.credentials.sha256(dto.refreshToken);
    const credential = await this.prisma.credential.findFirst({
      where: { secretHash: hash, type: 'REFRESH_TOKEN' },
    });
    if (!credential) {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED,
        outcome: 'FAILURE',
        requestId: ctx.requestId,
        metadata: { reason: 'REFRESH_TOKEN_INVALID' },
      });
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }

    // A rotated token presented again indicates replay: revoke every session
    // of that principal and invalidate outstanding access tokens.
    if (credential.status === 'ROTATED') {
      await this.handleRefreshReuse(credential.principalId, credential.id, ctx);
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }

    if (credential.status !== 'ACTIVE') {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED,
        outcome: 'FAILURE',
        actorPrincipalId: credential.principalId,
        requestId: ctx.requestId,
        metadata: { reason: 'REFRESH_TOKEN_REVOKED' },
      });
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }

    if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now()) {
      await this.prisma.credential.update({
        where: { id: credential.id },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'expired' },
      });
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED,
        outcome: 'FAILURE',
        actorPrincipalId: credential.principalId,
        requestId: ctx.requestId,
        metadata: { reason: 'REFRESH_TOKEN_EXPIRED' },
      });
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }

    const principal = await this.prisma.principal.findUnique({
      where: { id: credential.principalId },
    });
    if (!principal || principal.status !== 'ACTIVE' || principal.kind !== 'HUMAN') {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED,
        outcome: 'FAILURE',
        actorPrincipalId: credential.principalId,
        requestId: ctx.requestId,
        metadata: { reason: 'PRINCIPAL_DISABLED' },
      });
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }

    // Consume the presented token atomically: only one concurrent request can
    // move it from ACTIVE to ROTATED. A loser is treated exactly like replay of
    // a rotated token so parallel reuse cannot mint extra refresh tokens.
    const newRefresh = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.credential.updateMany({
        where: { id: credential.id, status: 'ACTIVE' },
        data: {
          status: 'ROTATED',
          revokedAt: new Date(),
          revokedReason: 'rotated',
          lastUsedAt: new Date(),
        },
      });
      if (claimed.count !== 1) return null;
      return this.credentials.issueRefreshToken(
        tx,
        principal.id,
        this.config.refreshTokenTtlSeconds,
      );
    });
    if (!newRefresh) {
      await this.handleRefreshReuse(principal.id, credential.id, ctx);
      throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid refresh token');
    }
    const access = await this.tokens.signAccessToken({
      principalId: principal.id,
      kind: principal.kind,
      tokenVersion: principal.tokenVersion,
      registrationId: null,
    });
    await this.audit.record({
      action: AUDIT_ACTIONS.AUTH_TOKEN_REFRESHED,
      outcome: 'SUCCESS',
      actorPrincipalId: principal.id,
      actorKind: principal.kind,
      requestId: ctx.requestId,
      metadata: { credentialId: credential.id },
    });
    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: newRefresh.token,
      refreshTokenExpiresIn: newRefresh.expiresIn,
      principal: toPublicPrincipal(principal),
    };
  }

  /**
   * Handles refresh-token replay (sequential or concurrent): revoke every
   * refresh token of the principal and bump tokenVersion so outstanding access
   * tokens are rejected on the next request.
   */
  private async handleRefreshReuse(
    principalId: string,
    credentialId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.credentials.revokeCredentials(tx, principalId, {
        types: ['REFRESH_TOKEN'],
        reason: 'reuse_detected',
      });
      await this.credentials.bumpTokenVersion(tx, principalId);
    });
    await this.audit.record({
      action: AUDIT_ACTIONS.AUTH_REFRESH_REUSE_DETECTED,
      outcome: 'DENIED',
      actorPrincipalId: principalId,
      requestId: ctx.requestId,
      metadata: { credentialId },
    });
  }

  async logout(actor: AuthenticatedPrincipal, _dto: LogoutDto, ctx: RequestContext): Promise<void> {
    // There is no per-session identifier in the access token, so logout is
    // principal-wide: revoke every refresh token and bump tokenVersion so all
    // outstanding access tokens and refresh tokens stop working immediately.
    await this.prisma.$transaction(async (tx) => {
      await this.credentials.revokeCredentials(tx, actor.principalId, {
        types: ['REFRESH_TOKEN'],
        reason: 'logout',
      });
      await this.credentials.bumpTokenVersion(tx, actor.principalId);
    });
    await this.audit.record({
      action: AUDIT_ACTIONS.AUTH_LOGOUT,
      outcome: 'SUCCESS',
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      requestId: ctx.requestId,
    });
  }

  async agentAuth(dto: AgentAuthDto, ctx: RequestContext): Promise<AgentTokenResponse> {
    const limit = positiveEnv('AGENT_AUTH_RATE_LIMIT_MAX', 120);
    const windowSeconds = positiveEnv('AGENT_AUTH_RATE_LIMIT_WINDOW_SECONDS', 60);
    const decisions = await Promise.all([
      this.rateLimit.consume(
        RateLimitService.opaqueKey('agent-auth:credential', dto.credentialId),
        limit,
        windowSeconds,
      ),
      this.rateLimit.consume(
        RateLimitService.opaqueKey('agent-auth:ip', ctx.clientIp ?? 'unknown'),
        limit,
        windowSeconds,
      ),
    ]);
    if (decisions.some((decision) => !decision.allowed)) {
      const retryAfter = Math.max(...decisions.map((decision) => decision.retryAfterSeconds));
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        outcome: 'FAILURE',
        requestId: ctx.requestId,
        metadata: { reason: 'RATE_LIMITED' },
      });
      throw apiError(
        HttpStatus.TOO_MANY_REQUESTS,
        ERROR_CODES.TOO_MANY_REQUESTS,
        'Too many agent authentication attempts, try again later',
        { retryAfterSeconds: retryAfter },
      );
    }
    const credential = await this.prisma.credential.findUnique({
      where: { id: dto.credentialId },
    });
    const presentedHash = this.credentials.sha256(dto.secret);
    const secretMatches =
      credential !== null && this.credentials.safeEqualHex(credential.secretHash, presentedHash);
    const credentialUsable =
      credential !== null &&
      credential.type === 'AGENT_SECRET' &&
      credential.status === 'ACTIVE' &&
      secretMatches &&
      (!credential.expiresAt || credential.expiresAt.getTime() > Date.now());

    if (!credentialUsable || !credential) {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        outcome: 'FAILURE',
        actorPrincipalId: credential?.principalId ?? null,
        requestId: ctx.requestId,
        metadata: { reason: 'INVALID_AGENT_CREDENTIAL' },
      });
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid agent credentials',
      );
    }

    const principal = await this.prisma.principal.findUnique({
      where: { id: credential.principalId },
      include: { agentRegistration: true },
    });
    const registration = principal?.agentRegistration;
    if (!principal || principal.kind !== 'AGENT' || !registration) {
      await this.audit.record({
        action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        outcome: 'FAILURE',
        actorPrincipalId: credential.principalId,
        requestId: ctx.requestId,
        metadata: { reason: 'AGENT_REGISTRATION_MISSING' },
      });
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid agent credentials',
      );
    }
    if (principal.status !== 'ACTIVE') {
      await this.audit.record({
        organizationId: registration.organizationId,
        action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        outcome: 'FAILURE',
        actorPrincipalId: principal.id,
        actorKind: principal.kind,
        requestId: ctx.requestId,
        metadata: { reason: 'PRINCIPAL_DISABLED' },
      });
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid agent credentials',
      );
    }
    if (registration.status !== 'ACTIVE') {
      await this.audit.record({
        organizationId: registration.organizationId,
        action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        outcome: 'FAILURE',
        actorPrincipalId: principal.id,
        actorKind: principal.kind,
        requestId: ctx.requestId,
        metadata: { reason: 'AGENT_REGISTRATION_INACTIVE' },
      });
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid agent credentials',
      );
    }

    await this.prisma.credential.update({
      where: { id: credential.id },
      data: { lastUsedAt: new Date() },
    });
    const access = await this.tokens.signAccessToken({
      principalId: principal.id,
      kind: principal.kind,
      tokenVersion: principal.tokenVersion,
      registrationId: registration.id,
    });
    await this.audit.record({
      organizationId: registration.organizationId,
      action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGED,
      outcome: 'SUCCESS',
      actorPrincipalId: principal.id,
      actorKind: principal.kind,
      resourceType: 'agent_registration',
      resourceId: registration.id,
      requestId: ctx.requestId,
    });
    return {
      tokenType: 'Bearer',
      accessToken: access.token,
      expiresIn: access.expiresIn,
      principal: toPublicPrincipal(principal),
    };
  }
}
