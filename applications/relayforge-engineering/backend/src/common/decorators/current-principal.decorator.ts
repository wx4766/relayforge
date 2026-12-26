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
}

/** Extracts the request correlation id for audit records. */
export function getRequestContext(req: Request): RequestContext {
  const id = (req as Partial<RequestWithId>).requestId;
  return { requestId: typeof id === 'string' && id.length > 0 ? id : 'unknown' };
}
