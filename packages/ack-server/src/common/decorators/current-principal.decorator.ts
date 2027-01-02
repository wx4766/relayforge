import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal, RequestWithId } from '../auth-principal';

/** Injects the authenticated principal populated by AuthGuard. */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedPrincipal => {
    const req = ctx.switchToHttp().getRequest<Request & { auth?: AuthenticatedPrincipal }>();
    if (!req.auth) {
      throw new Error('CurrentPrincipal used on a route without AuthGuard');
    }
    return req.auth;
  },
);

export interface RequestContext {
  requestId: string;
  /** ADR-0013 trace id; falls back to requestId when no upstream trace was supplied. */
  traceId?: string;
  /** Client IP as resolved by Express (honours TRUST_PROXY when configured). */
  clientIp?: string;
}

/** Extracts the request correlation id for audit records. */
export function getRequestContext(req: Request): RequestContext {
  const request = req as Partial<RequestWithId>;
  const id = request.requestId;
  const requestId = typeof id === 'string' && id.length > 0 ? id : 'unknown';
  const traceId =
    typeof request.traceId === 'string' && request.traceId.length > 0 ? request.traceId : requestId;
  const ip = (req as { ip?: unknown }).ip;
  const clientIp = typeof ip === 'string' && ip.length > 0 && ip.length <= 64 ? ip : undefined;
  return { requestId, traceId, ...(clientIp ? { clientIp } : {}) };
}
