export const HEALTH_SERVICE_NAME = 'relayforge-engineering-backend';
export const HEALTH_SERVICE_VERSION = '0.1.0';

export interface ReadinessCheck {
  status: 'ok' | 'error';
  latencyMs: number;
  detail?: string;
}

export interface DependencyCheck {
  status: 'ok' | 'error' | 'disabled';
  latencyMs?: number;
  detail?: string;
  versioning?: string;
}

export interface OutboxHealth {
  pending: number;
  retry: number;
  processing: number;
  deadLetter: number;
  oldestOpenAgeSeconds: number | null;
  lastProcessedAt: string | null;
}

export interface DeliveryHealth {
  pending: number;
  retry: number;
  dispatching: number;
  deadLetter: number;
  lastDeliveredAt: string | null;
}

export interface InboxHealth {
  pending: number;
  oldestPendingAgeSeconds: number | null;
}

export interface LeaseHealth {
  active: number;
  overdue: number;
}

export interface WorkerHealth {
  outbox: OutboxHealth;
  delivery: DeliveryHealth;
  inbox: InboxHealth;
  leases: LeaseHealth;
  lastSuccessAt: string | null;
}

export interface WorkerHealthThresholds {
  maxOutboxBacklog: number;
  maxInboxAgeSeconds: number;
}
