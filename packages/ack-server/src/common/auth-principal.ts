import type { PrincipalKind } from '@relayforge/ack-core';
import type { Request } from 'express';

/** Identity attached to a request after successful token authentication. */
export interface AuthenticatedPrincipal {
  principalId: string;
  kind: PrincipalKind;
  tokenVersion: number;
  registrationId: string | null;
  displayName: string;
}

export interface RequestWithId extends Request {
  requestId: string;
  traceId: string;
}

export interface RequestWithAuth extends RequestWithId {
  auth?: AuthenticatedPrincipal;
}
