import {
  metrics,
  type Attributes,
  type Counter,
  type Histogram,
  type Meter,
  type ObservableGauge,
  type ObservableResult,
} from '@opentelemetry/api';
import { AGENT_ONLINE_WINDOW_MULTIPLIER } from '@relayforge/ack-core';
import type { PrismaService } from '../prisma/prisma.service';

export const METER_NAME = 'relayforge';

/** Latency buckets sized for HTTP/worker seconds (not the SDK's millisecond defaults). */
export const DURATION_BUCKET_BOUNDARIES = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
];

const OUTBOX_OPEN_STATUSES = ['PENDING', 'RETRY', 'PROCESSING'] as const;
const WORK_ITEM_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED'] as const;
const EXECUTION_STATUSES = [
  'RUNNING',
  'WAITING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
] as const;

export type WorkItemClosureOutcome = 'done' | 'cancelled';
export type ExecutionCompletionOutcome = 'succeeded' | 'failed' | 'cancelled' | 'expired';

export interface RelayForgeInstruments {
  httpRequests: Counter;
  httpDuration: Histogram;
  outboxEvents: Counter;
  deliveryAttempts: Counter;
  deliveryRetries: Counter;
  deliveryDeadLetters: Counter;
  leaseExpirations: Counter;
  staleCompletions: Counter;
  executionCompletions: Counter;
  workItemClosures: Counter;
  artifactFinalize: Counter;
  artifactFinalizeDuration: Histogram;
  verificationRuns: Counter;
  verificationDuration: Histogram;
  decisionResolutions: Counter;
  decisionApprovalLatency: Histogram;
  githubRequests: Counter;
  githubRateLimited: Counter;
  unauthorizedMerges: Counter;
  policyDenies: Counter;
  outboxBacklog: ObservableGauge;
  inboxPending: ObservableGauge;
  inboxOldestPendingAge: ObservableGauge;
  agentHeartbeatAge: ObservableGauge;
  agentOnline: ObservableGauge;
  workItems: ObservableGauge;
  executions: ObservableGauge;
}

/**
 * Counter series evaluated by `increase(...)` alert rules are primed with a
 * zero data point at instrument creation. Prometheus requires two samples
 * (zero baseline + first increment) to compute `increase() > 0`; without
 * priming, the first occurrence of a one-shot event such as an unauthorized
 * merge (critical) would never fire its alert. All primed label sets come from
 * fixed, low-cardinality enums.
 */
export const ALERT_COUNTER_PRIMES = [
  {
    instrument: 'deliveryDeadLetters',
    metric: 'relayforge_delivery_dead_letters_total',
    alert: 'RelayForgeDeliveryDeadLetters',
  },
  {
    instrument: 'unauthorizedMerges',
    metric: 'relayforge_merge_unauthorized_total',
    alert: 'RelayForgeUnauthorizedMerge',
  },
  {
    instrument: 'artifactFinalize',
    metric: 'relayforge_artifact_finalize_total',
    alert: 'RelayForgeArtifactFinalizeFailures',
    attributes: { outcome: 'rejected' },
  },
  {
    instrument: 'artifactFinalize',
    metric: 'relayforge_artifact_finalize_total',
    alert: 'RelayForgeArtifactFinalizeFailures',
    attributes: { outcome: 'failed' },
  },
  {
    instrument: 'verificationRuns',
    metric: 'relayforge_verification_runs_total',
    alert: 'RelayForgeVerificationFailures',
    attributes: { status: 'FAILED' },
  },
  {
    instrument: 'verificationRuns',
    metric: 'relayforge_verification_runs_total',
    alert: 'RelayForgeVerificationFailures',
    attributes: { status: 'ERROR' },
  },
  {
    instrument: 'githubRateLimited',
    metric: 'relayforge_github_rate_limited_total',
    alert: 'RelayForgeGitHubRateLimited',
    attributes: { operation: 'pull_request.get' },
  },
  {
    instrument: 'githubRateLimited',
    metric: 'relayforge_github_rate_limited_total',
    alert: 'RelayForgeGitHubRateLimited',
    attributes: { operation: 'commit_status.create' },
  },
  {
    instrument: 'githubRateLimited',
    metric: 'relayforge_github_rate_limited_total',
    alert: 'RelayForgeGitHubRateLimited',
    attributes: { operation: 'rate_limit.get' },
  },
  {
    instrument: 'executionCompletions',
    metric: 'relayforge_execution_completions_total',
    alert: 'RelayForgeExecutionFailureRateHigh',
    attributes: { outcome: 'failed' },
  },
  {
    instrument: 'executionCompletions',
    metric: 'relayforge_execution_completions_total',
    alert: 'RelayForgeExecutionFailureRateHigh',
    attributes: { outcome: 'succeeded' },
  },
  {
    instrument: 'executionCompletions',
    metric: 'relayforge_execution_completions_total',
    alert: 'RelayForgeExecutionFailureRateHigh',
    attributes: { outcome: 'cancelled' },
  },
  {
    instrument: 'executionCompletions',
    metric: 'relayforge_execution_completions_total',
    alert: 'RelayForgeExecutionFailureRateHigh',
    attributes: { outcome: 'expired' },
  },
  {
    instrument: 'workItemClosures',
    metric: 'relayforge_work_item_closures_total',
    alert: 'RelayForgeWorkItemCompletionDegraded',
    attributes: { outcome: 'done' },
  },
  {
    instrument: 'workItemClosures',
    metric: 'relayforge_work_item_closures_total',
    alert: 'RelayForgeWorkItemCompletionDegraded',
    attributes: { outcome: 'cancelled' },
  },
] as const;

type PrimedCounterKey = (typeof ALERT_COUNTER_PRIMES)[number]['instrument'];

let instruments: RelayForgeInstruments | undefined;
let prismaSource: (() => PrismaService | undefined) | undefined;

/**
 * Wires the DB-backed observable gauges to the app's Prisma client. Called by
 * ObservabilityService at boot; the callbacks tolerate a missing/disconnected
 * client so telemetry never breaks a request or a collection cycle.
 */
export function setMetricsPrismaSource(
  source: (() => PrismaService | undefined) | undefined,
): void {
  prismaSource = source;
}

function currentPrisma(): PrismaService | undefined {
  try {
    return prismaSource?.();
  } catch {
    return undefined;
  }
}

async function observeOutboxBacklog(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const groups = await prisma.outboxEvent.groupBy({
      by: ['status'],
      where: { status: { in: [...OUTBOX_OPEN_STATUSES] } },
      _count: true,
    });
    const counts = new Map<string, number>(
      groups.map((group) => [String(group.status), group._count]),
    );
    for (const status of OUTBOX_OPEN_STATUSES) {
      result.observe(counts.get(status) ?? 0, { status });
    }
  } catch {
    // Transient DB failures must not abort metric collection.
  }
}

async function observeInbox(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const aggregate = await prisma.inboxEntry.aggregate({
      // Only agent recipients have a processable inbox (ack/process require an
      // AGENT actor); human inbox rows stay PENDING by design and must not be
      // reported as lagging delivery work.
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
      _count: true,
      _min: { createdAt: true },
    });
    result.observe(aggregate._count);
  } catch {
    // ignore
  }
}

async function observeInboxAge(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const oldest = await prisma.inboxEntry.findFirst({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { createdAt: true },
    });
    result.observe(oldest ? Math.max(0, (Date.now() - oldest.createdAt.getTime()) / 1000) : 0);
  } catch {
    // ignore
  }
}

async function observeAgentHeartbeatAge(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const oldest = await prisma.agentRegistration.findFirst({
      where: { status: 'ACTIVE', lastHeartbeatAt: { not: null } },
      orderBy: { lastHeartbeatAt: 'asc' },
      select: { lastHeartbeatAt: true },
    });
    const last = oldest?.lastHeartbeatAt;
    result.observe(last ? Math.max(0, (Date.now() - last.getTime()) / 1000) : 0);
  } catch {
    // ignore
  }
}

/**
 * ACTIVE agent registrations whose latest heartbeat falls inside their online
 * window (`heartbeatIntervalSeconds * AGENT_ONLINE_WINDOW_MULTIPLIER`), the
 * same rule the API uses for `presence.online`.
 */
async function observeAgentOnline(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const registrations = await prisma.agentRegistration.findMany({
      where: { status: 'ACTIVE', lastHeartbeatAt: { not: null } },
      select: { heartbeatIntervalSeconds: true, lastHeartbeatAt: true },
    });
    const now = Date.now();
    const online = registrations.filter((registration) => {
      const last = registration.lastHeartbeatAt?.getTime();
      if (last === undefined) return false;
      const windowSeconds = registration.heartbeatIntervalSeconds * AGENT_ONLINE_WINDOW_MULTIPLIER;
      return now - last <= windowSeconds * 1000;
    }).length;
    result.observe(online);
  } catch {
    // ignore
  }
}

async function observeWorkItemStatus(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const groups = await prisma.workItem.groupBy({ by: ['status'], _count: true });
    const counts = new Map<string, number>(
      groups.map((group) => [String(group.status), group._count]),
    );
    for (const status of WORK_ITEM_STATUSES) {
      result.observe(counts.get(status) ?? 0, { status });
    }
  } catch {
    // ignore
  }
}

async function observeExecutionStatus(result: ObservableResult): Promise<void> {
  const prisma = currentPrisma();
  if (!prisma) return;
  try {
    const groups = await prisma.execution.groupBy({ by: ['status'], _count: true });
    const counts = new Map<string, number>(
      groups.map((group) => [String(group.status), group._count]),
    );
    for (const status of EXECUTION_STATUSES) {
      result.observe(counts.get(status) ?? 0, { status });
    }
  } catch {
    // ignore
  }
}

function createInstruments(meter: Meter): RelayForgeInstruments {
  const buckets = DURATION_BUCKET_BOUNDARIES;
  const outboxBacklog = meter.createObservableGauge('relayforge.outbox.backlog', {
    description: 'Outbox events not yet completed (PENDING/RETRY/PROCESSING), by status',
    unit: '1',
  });
  outboxBacklog.addCallback(observeOutboxBacklog);

  const inboxPending = meter.createObservableGauge('relayforge.inbox.pending', {
    description: 'Inbox entries awaiting acknowledgement/processing',
    unit: '1',
  });
  inboxPending.addCallback(observeInbox);

  const inboxOldestPendingAge = meter.createObservableGauge(
    'relayforge.inbox.oldest_pending_age_seconds',
    {
      description: 'Age in seconds of the oldest pending inbox entry (0 when none)',
      unit: 's',
    },
  );
  inboxOldestPendingAge.addCallback(observeInboxAge);

  const agentHeartbeatAge = meter.createObservableGauge('relayforge.agent.heartbeat_age_seconds', {
    description: 'Age in seconds of the oldest ACTIVE agent heartbeat (0 when none)',
    unit: 's',
  });
  agentHeartbeatAge.addCallback(observeAgentHeartbeatAge);

  const agentOnline = meter.createObservableGauge('relayforge.agent.online', {
    description: 'ACTIVE agent registrations whose latest heartbeat is inside their online window',
    unit: '1',
  });
  agentOnline.addCallback(observeAgentOnline);

  const workItems = meter.createObservableGauge('relayforge.work_items', {
    description:
      'Work items by status (OPEN/IN_PROGRESS/WAITING/DONE/CANCELLED); completion rate is DONE/(DONE+CANCELLED) over a window',
    unit: '1',
  });
  workItems.addCallback(observeWorkItemStatus);

  const executions = meter.createObservableGauge('relayforge.executions', {
    description:
      'Executions by status (RUNNING/WAITING/SUCCEEDED/FAILED/CANCELLED/EXPIRED); failure rate is FAILED over terminal executions',
    unit: '1',
  });
  executions.addCallback(observeExecutionStatus);

  return {
    outboxBacklog,
    inboxPending,
    inboxOldestPendingAge,
    agentHeartbeatAge,
    agentOnline,
    workItems,
    executions,
    httpRequests: meter.createCounter('relayforge.http.server.requests', {
      description: 'HTTP requests handled by the API, by method/route/status',
      unit: '1',
    }),
    httpDuration: meter.createHistogram('relayforge.http.server.duration', {
      description: 'HTTP request duration in seconds, by method/route/status',
      unit: 's',
      advice: { explicitBucketBoundaries: buckets },
    }),
    outboxEvents: meter.createCounter('relayforge.outbox.events', {
      description: 'Outbox events completed/failed/dead-lettered, by event type and outcome',
      unit: '1',
    }),
    deliveryAttempts: meter.createCounter('relayforge.delivery.attempts', {
      description: 'Delivery attempts by outcome (success/failure)',
      unit: '1',
    }),
    deliveryRetries: meter.createCounter('relayforge.delivery.retries', {
      description: 'Deliveries scheduled for retry',
      unit: '1',
    }),
    deliveryDeadLetters: meter.createCounter('relayforge.delivery.dead_letters', {
      description: 'Deliveries moved to the dead-letter state',
      unit: '1',
    }),
    leaseExpirations: meter.createCounter('relayforge.execution.lease_expirations', {
      description: 'Execution leases that expired overdue',
      unit: '1',
    }),
    staleCompletions: meter.createCounter('relayforge.execution.stale_completions', {
      description: 'Execution mutations rejected because the lease fencing token was stale',
      unit: '1',
    }),
    executionCompletions: meter.createCounter('relayforge.execution.completions', {
      description:
        'Executions reaching a terminal state, by outcome (succeeded/failed/cancelled/expired)',
      unit: '1',
    }),
    workItemClosures: meter.createCounter('relayforge.work_item.closures', {
      description: 'Work items closed, by outcome (done/cancelled)',
      unit: '1',
    }),
    artifactFinalize: meter.createCounter('relayforge.artifact.finalize', {
      description: 'Artifact finalize outcomes (available/rejected/failed)',
      unit: '1',
    }),
    artifactFinalizeDuration: meter.createHistogram('relayforge.artifact.finalize.duration', {
      description: 'Artifact finalize duration in seconds, by outcome',
      unit: 's',
      advice: { explicitBucketBoundaries: buckets },
    }),
    verificationRuns: meter.createCounter('relayforge.verification.runs', {
      description: 'Completed verification runs by status (PASSED/FAILED/ERROR)',
      unit: '1',
    }),
    verificationDuration: meter.createHistogram('relayforge.verification.duration', {
      description: 'Verification run duration in seconds, by status',
      unit: 's',
      advice: { explicitBucketBoundaries: buckets },
    }),
    decisionResolutions: meter.createCounter('relayforge.decision.resolutions', {
      description: 'Decisions resolved (approved/rejected)',
      unit: '1',
    }),
    decisionApprovalLatency: meter.createHistogram('relayforge.decision.approval_latency', {
      description: 'Seconds from decision request to approval/rejection',
      unit: 's',
      advice: { explicitBucketBoundaries: buckets },
    }),
    githubRequests: meter.createCounter('relayforge.github.requests', {
      description: 'GitHub API calls by operation, outcome and status class',
      unit: '1',
    }),
    githubRateLimited: meter.createCounter('relayforge.github.rate_limited', {
      description: 'GitHub API calls that hit rate limiting (HTTP 429 or exhausted quota)',
      unit: '1',
    }),
    unauthorizedMerges: meter.createCounter('relayforge.merge.unauthorized', {
      description:
        'External merges recorded without a valid merge authorization (MERGED_UNAUTHORIZED)',
      unit: '1',
    }),
    policyDenies: meter.createCounter('relayforge.policy.denies', {
      description: 'Authorization denials by permission and stable reason code',
      unit: '1',
    }),
  };
}

function primeAlertCounters(current: RelayForgeInstruments): void {
  const counters: Record<PrimedCounterKey, Counter> = {
    deliveryDeadLetters: current.deliveryDeadLetters,
    unauthorizedMerges: current.unauthorizedMerges,
    artifactFinalize: current.artifactFinalize,
    verificationRuns: current.verificationRuns,
    githubRateLimited: current.githubRateLimited,
    executionCompletions: current.executionCompletions,
    workItemClosures: current.workItemClosures,
  };
  for (const prime of ALERT_COUNTER_PRIMES) {
    counters[prime.instrument].add(0, 'attributes' in prime ? prime.attributes : undefined);
  }
}

/**
 * Instruments are created lazily against the current global MeterProvider so
 * early imports never bind them to the no-op provider before an SDK registers.
 */
export function getInstruments(): RelayForgeInstruments {
  if (!instruments) {
    instruments = createInstruments(metrics.getMeter(METER_NAME));
    primeAlertCounters(instruments);
  }
  return instruments;
}

export function recordHttpRequest(input: {
  method: string;
  route: string;
  statusCode: number;
  durationSeconds: number;
}): void {
  const attributes: Attributes = {
    'http.request.method': input.method,
    'http.route': input.route,
    'http.response.status_code': input.statusCode,
  };
  const current = getInstruments();
  current.httpRequests.add(1, attributes);
  current.httpDuration.record(Math.max(0, input.durationSeconds), attributes);
}

export function recordOutboxEvent(
  eventType: string,
  outcome: 'processed' | 'failed' | 'dead_letter',
): void {
  getInstruments().outboxEvents.add(1, { event_type: eventType, outcome });
}

export function recordDeliveryAttempt(outcome: 'success' | 'failure'): void {
  getInstruments().deliveryAttempts.add(1, { outcome });
}

export function recordDeliveryRetry(): void {
  getInstruments().deliveryRetries.add(1);
}

export function recordDeliveryDeadLetter(): void {
  getInstruments().deliveryDeadLetters.add(1);
}

export function recordLeaseExpiration(): void {
  getInstruments().leaseExpirations.add(1);
}

export function recordStaleCompletion(): void {
  getInstruments().staleCompletions.add(1);
}

export function recordExecutionCompletion(outcome: ExecutionCompletionOutcome): void {
  getInstruments().executionCompletions.add(1, { outcome });
}

export function recordWorkItemClosure(outcome: WorkItemClosureOutcome): void {
  getInstruments().workItemClosures.add(1, { outcome });
}

export function recordArtifactFinalize(
  outcome: 'available' | 'rejected' | 'failed',
  durationSeconds: number,
): void {
  const current = getInstruments();
  current.artifactFinalize.add(1, { outcome });
  current.artifactFinalizeDuration.record(Math.max(0, durationSeconds), { outcome });
}

export function recordVerification(status: string, durationSeconds: number): void {
  const current = getInstruments();
  current.verificationRuns.add(1, { status });
  current.verificationDuration.record(Math.max(0, durationSeconds), { status });
}

export function recordDecisionResolution(outcome: string, latencySeconds: number): void {
  const current = getInstruments();
  current.decisionResolutions.add(1, { outcome });
  current.decisionApprovalLatency.record(Math.max(0, latencySeconds), { outcome });
}

export function recordGitHubRequest(
  operation: string,
  outcome: 'success' | 'error',
  statusClass: string,
): void {
  getInstruments().githubRequests.add(1, { operation, outcome, status_class: statusClass });
}

export function recordGitHubRateLimited(operation: string): void {
  getInstruments().githubRateLimited.add(1, { operation });
}

export function recordUnauthorizedMerge(): void {
  getInstruments().unauthorizedMerges.add(1);
}

export function recordPolicyDeny(permission: string, reason: string): void {
  getInstruments().policyDenies.add(1, { permission, reason });
}
