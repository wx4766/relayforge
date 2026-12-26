import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { RequestWithAuth } from '../common/auth-principal';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { TokenService, TokenVerificationError } from './token.service';

/**
 * Global authentication guard. Verifies the bearer JWT, then confirms against
 * the database that the principal is active, the token version matches (so
 * logout/revocation/credential rotation take effect immediately) and, for
 * agents, that the registration is still ACTIVE. Every rejection is audited.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async reject(
    req: RequestWithAuth,
    message: string,
    reason: string,
    actor?: { principalId: string; kind: 'HUMAN' | 'AGENT' } | null,
  ): Promise<never> {
    await this.audit.record({
      actorPrincipalId: actor?.principalId ?? null,
      actorKind: actor?.kind ?? null,
      action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED,
      outcome: 'FAILURE',
      requestId: req.requestId,
      metadata: { reason, method: req.method, path: req.path },
    });
    throw apiError(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, message);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const header = req.headers.authorization;
    const raw = Array.isArray(header) ? header[0] : header;
    if (!raw || !raw.startsWith('Bearer ')) {
      return this.reject(req, 'Authentication required', 'MISSING_TOKEN');
    }
    const token = raw.slice('Bearer '.length).trim();
    if (!token) {
      return this.reject(req, 'Authentication required', 'MISSING_TOKEN');
    }

    let claims;
    try {
      claims = await this.tokens.verifyAccessToken(token);
    } catch (error) {
      const reason = error instanceof TokenVerificationError ? error.reason : 'TOKEN_INVALID';
      return this.reject(req, 'Invalid or expired token', reason);
    }

    const principal = await this.prisma.principal.findUnique({
      where: { id: claims.principalId },
      include: { agentRegistration: true },
    });
    if (!principal) {
      return this.reject(req, 'Invalid or expired token', 'PRINCIPAL_NOT_FOUND');
    }
    if (principal.status !== 'ACTIVE') {
      return this.reject(req, 'Invalid or expired token', 'PRINCIPAL_DISABLED', {
        principalId: principal.id,
        kind: principal.kind,
      });
    }
    if (principal.kind !== claims.kind) {
      return this.reject(req, 'Invalid or expired token', 'TOKEN_INVALID', {
        principalId: principal.id,
        kind: principal.kind,
      });
    }
    if (principal.tokenVersion !== claims.tokenVersion) {
      return this.reject(req, 'Invalid or expired token', 'TOKEN_REVOKED', {
        principalId: principal.id,
        kind: principal.kind,
      });
    }
    if (principal.kind === 'AGENT') {
      const registration = principal.agentRegistration;
      if (!registration) {
        return this.reject(req, 'Invalid or expired token', 'AGENT_REGISTRATION_MISSING', {
          principalId: principal.id,
          kind: principal.kind,
        });
      }
      if (registration.status !== 'ACTIVE') {
        const reason = registration.status === 'REVOKED' ? 'AGENT_REVOKED' : 'AGENT_SUSPENDED';
        return this.reject(req, 'Invalid or expired token', reason, {
          principalId: principal.id,
          kind: principal.kind,
        });
      }
    }

    req.auth = {
      principalId: principal.id,
      kind: principal.kind,
      tokenVersion: principal.tokenVersion,
      registrationId: principal.agentRegistration?.id ?? null,
      displayName: principal.displayName,
    };
    return true;
  }
}
