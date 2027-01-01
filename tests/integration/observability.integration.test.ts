import type { INestApplication } from '@nestjs/common';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { ResourceMetrics } from '@opentelemetry/sdk-metrics';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ENGINEERING_AUDIT_ACTIONS, PATCH_ARTIFACT_TYPE } from '@relayforge/engineering-domain';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { GithubWebhookService } from '../../applications/relayforge-engineering/backend/src/patches/github-webhook.service';
import { GitHubService } from '../../applications/relayforge-engineering/backend/src/patches/github/github.service';
import { ExecutionsService } from '../../applications/relayforge-engineering/backend/src/work/executions.service';
import { api, bearer } from '../support/http';
import { installTelemetryHarness, type TelemetryHarness } from '../support/telemetry';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface MetricLike {
  descriptor: { name: string };
  dataPoints: Array<{
    attributes: Record<string, unknown>;
    value: number | { count: number; sum: number };
  }>;
}

function findMetric(resourceMetrics: ResourceMetrics[], name: string): MetricLike | undefined {
  for (const resource of resourceMetrics) {
    for (const scope of resource.scopeMetrics) {
      for (const metric of scope.metrics) {
        if (metric.descriptor.name === name) return metric as unknown as MetricLike;
      }
    }
  }
  return undefined;
}

function matches(attributes: Record<string, unknown>, expected: Record<string, unknown>): boolean {
  return Object.entries(expected).every(([key, value]) => attributes[key] === value);
}

function counterTotal(
  resourceMetrics: ResourceMetrics[],
  name: string,
  expected: Record<string, unknown> = {},
): number {
  const metric = findMetric(resourceMetrics, name);
  if (!metric) return 0;
  return metric.dataPoints
    .filter((point) => matches(point.attributes, expected) && typeof point.value === 'number')
    .reduce((sum, point) => sum + (point.value as number), 0);
}

function histogramCount(
  resourceMetrics: ResourceMetrics[],
  name: string,
  expected: Record<string, unknown> = {},
): number {
  const metric = findMetric(resourceMetrics, name);
  if (!metric) return 0;
  return metric.dataPoints
    .filter((point) => matches(point.attributes, expected) && typeof point.value === 'object')
    .reduce((sum, point) => sum + (point.value as { count: number }).count, 0);
}

function gaugeValue(
  resourceMetrics: ResourceMetrics[],
  name: string,
  expected: Record<string, unknown> = {},
): number | undefined {
  const metric = findMetric(resourceMetrics, name);
  const point = metric?.dataPoints.find((candidate) => matches(candidate.attributes, expected));
  return point && typeof point.value === 'number' ? point.value : undefined;
}

function attrs(span: ReadableSpan): Record<string, unknown> {
  return span.attributes as unknown as Record<string, unknown>;
}

function traceparent(traceId: string, spanId: string): string {
  return `00-${traceId}-${spanId}-01`;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

const hex = (pair: string, repeat: number): string => pair.repeat(repeat);

describe.skipIf(!testDatabaseUrl)('RF-014 OpenTelemetry traces, metrics and correlation', () => {
  let harness: TelemetryHarness;
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;
  let githubStub: Server | null = null;

  beforeAll(async () => {
    harness = installTelemetryHarness();
    app = await createTestApp();
    prisma = createTestPrisma();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    harness.reset();
    tenant = await seedTenantFixture(app, prisma, 'a');
    harness.reset();
  });

  afterAll(async () => {
    if (githubStub) {
      githubStub.closeAllConnections?.();
      await new Promise<void>((resolve) => githubStub!.close(() => resolve()));
      githubStub = null;
    }
    await app.close();
    await prisma.$disconnect();
    await harness.shutdown();
  });

  it('correlates HTTP server spans with traceparent/legacy trace ids and records HTTP metrics', async () => {
    const traceId = hex('1a', 16);
    const parentSpanId = hex('2b', 8);
    const baseline = await harness.collectMetrics();

    const response = await api(app)
      .get('/api/v1/principals/me')
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'req-otel-0001')
      .set('traceparent', traceparent(traceId, parentSpanId));
    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).toBe('req-otel-0001');
    expect(response.headers['x-trace-id']).toBe(traceId);
    expect(response.headers.traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    await settle();

    const httpSpan = harness
      .spans()
      .find(
        (span) =>
          span.name.startsWith('HTTP GET') &&
          attrs(span)['relayforge.request_id'] === 'req-otel-0001',
      );
    expect(httpSpan).toBeDefined();
    expect(httpSpan!.kind).toBe(SpanKind.SERVER);
    expect(httpSpan!.spanContext().traceId).toBe(traceId);
    expect(httpSpan!.parentSpanContext?.spanId).toBe(parentSpanId);
    expect(attrs(httpSpan!)['http.request.method']).toBe('GET');
    expect(attrs(httpSpan!)['http.response.status_code']).toBe(200);
    expect(attrs(httpSpan!)['relayforge.trace_id']).toBe(traceId);
    const route = String(attrs(httpSpan!)['http.route']);
    expect(route.endsWith('/principals/me')).toBe(true);
    expect(httpSpan!.name).toBe(`HTTP GET ${route}`);

    const afterHttp = await harness.collectMetrics();
    const httpAttrs = {
      'http.request.method': 'GET',
      'http.route': route,
      'http.response.status_code': 200,
    };
    expect(
      counterTotal(afterHttp, 'relayforge.http.server.requests', httpAttrs) -
        counterTotal(baseline, 'relayforge.http.server.requests', httpAttrs),
    ).toBe(1);
    expect(
      histogramCount(afterHttp, 'relayforge.http.server.duration', httpAttrs) -
        histogramCount(baseline, 'relayforge.http.server.duration', httpAttrs),
    ).toBe(1);

    // Legacy opaque x-trace-id: echoed as the business trace id; the OTel span keeps its own
    // W3C trace id and audit metadata carries both so spans and audit rows remain joinable.
    const legacyTraceId = 'legacy-trace-0001';
    const created = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/defect-cases`)
      .set(bearer(tenant.admin.token))
      .set('x-trace-id', legacyTraceId)
      .send({ title: 'Legacy trace id defect', description: 'legacy header' });
    expect(created.status).toBe(201);
    expect(created.headers['x-trace-id']).toBe(legacyTraceId);
    await settle();
    const legacySpan = harness
      .spans()
      .find((span) => attrs(span)['relayforge.request_id'] === created.headers['x-request-id']);
    expect(legacySpan).toBeDefined();
    expect(attrs(legacySpan!)['relayforge.trace_id']).toBe(legacyTraceId);
    expect(legacySpan!.spanContext().traceId).not.toBe(legacyTraceId);
    const audit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: created.body.id as string,
        action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED,
      },
    });
    expect(audit?.metadata).toMatchObject({
      traceId: legacyTraceId,
      otelTraceId: legacySpan!.spanContext().traceId,
    });
  });

  it('links message dispatch and delivery attempt spans to the API trace and records worker metrics', async () => {
    const traceId = hex('3c', 16);
    const parentSpanId = hex('4d', 8);
    const baseline = await harness.collectMetrics();

    const sent = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(traceId, parentSpanId))
      .send({ intent: 'NOTIFY', payload: { text: 'trace this message' } });
    expect(sent.status).toBe(201);
    expect(sent.headers['x-trace-id']).toBe(traceId);
    const messageId = sent.body.id as string;

    const outbox = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: messageId, eventType: 'message.dispatch' },
    });
    expect(outbox.payload).toMatchObject({ traceId });
    const storedTraceparent = (outbox.payload as Record<string, unknown>).traceparent as string;
    expect(storedTraceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    const httpSpanId = storedTraceparent.split('-')[2] as string;

    const deliveryService = app.get(DeliveryService);
    const summary = await deliveryService.runOnce({ workerId: 'obs-worker-1' });
    expect(summary.eventsProcessed).toBeGreaterThanOrEqual(1);
    expect(summary.deliveriesProcessed).toBeGreaterThanOrEqual(1);
    await settle();

    const dispatchSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'message.dispatch' &&
          attrs(span)['relayforge.outbox_event_id'] === outbox.id,
      );
    expect(dispatchSpan).toBeDefined();
    expect(dispatchSpan!.kind).toBe(SpanKind.CONSUMER);
    expect(dispatchSpan!.spanContext().traceId).toBe(traceId);
    expect(dispatchSpan!.parentSpanContext?.spanId).toBe(httpSpanId);
    expect(attrs(dispatchSpan!)).toMatchObject({
      'messaging.system': 'relayforge',
      'messaging.operation.type': 'process',
      'messaging.message.id': messageId,
      'relayforge.event_type': 'message.dispatch',
      'relayforge.project_id': tenant.projectId,
      'relayforge.outcome': 'processed',
    });

    const deliverySpans = harness
      .spans()
      .filter(
        (span) =>
          span.name === 'delivery.attempt' &&
          span.spanContext().traceId === traceId &&
          attrs(span)['messaging.message.id'] === messageId,
      );
    expect(deliverySpans.length).toBeGreaterThanOrEqual(1);
    for (const span of deliverySpans) {
      expect(span.kind).toBe(SpanKind.CONSUMER);
      expect(span.parentSpanContext?.spanId).toBe(httpSpanId);
      expect(attrs(span)).toMatchObject({
        'messaging.system': 'relayforge',
        'relayforge.delivery_id': expect.any(String),
        'relayforge.recipient_principal_id': expect.any(String),
        'relayforge.attempt_number': 1,
        'relayforge.outcome': 'success',
      });
      expect(attrs(span)['relayforge.delivery_id']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    }

    const after = await harness.collectMetrics();
    expect(
      counterTotal(after, 'relayforge.outbox.events', {
        event_type: 'message.dispatch',
        outcome: 'processed',
      }) -
        counterTotal(baseline, 'relayforge.outbox.events', {
          event_type: 'message.dispatch',
          outcome: 'processed',
        }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      counterTotal(after, 'relayforge.delivery.attempts', { outcome: 'success' }) -
        counterTotal(baseline, 'relayforge.delivery.attempts', { outcome: 'success' }),
    ).toBeGreaterThanOrEqual(1);
    // After a full dispatch cycle the outbox is drained: backlog gauges read zero.
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'PENDING' })).toBe(0);
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'RETRY' })).toBe(0);
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'PROCESSING' })).toBe(0);
    const pendingInbox = await prisma.inboxEntry.count({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
    });
    expect(pendingInbox).toBeGreaterThan(0);
    expect(gaugeValue(after, 'relayforge.inbox.pending')).toBe(pendingInbox);
  });

  it('propagates worker trace context into dead-letter audit and exposes backlog/inbox/heartbeat gauges', async () => {
    const deliveryService = app.get(DeliveryService);
    await deliveryService.runOnce({ workerId: 'obs-worker-gauge' });
    harness.reset();

    const traceId = hex('5e', 16);
    const parentSpanId = hex('6f', 8);
    const missingMessageId = randomUUID();
    const failingEvent = await prisma.outboxEvent.create({
      data: {
        projectId: tenant.projectId,
        eventType: 'message.dispatch',
        aggregateType: 'message',
        aggregateId: missingMessageId,
        payload: {
          messageId: missingMessageId,
          recipientPrincipalIds: [],
          traceId,
          traceparent: traceparent(traceId, parentSpanId),
        },
        maxAttempts: 1,
      },
    });
    await prisma.outboxEvent.create({
      data: {
        projectId: tenant.projectId,
        eventType: 'message.dispatch',
        aggregateType: 'message',
        aggregateId: randomUUID(),
        payload: {
          messageId: missingMessageId,
          recipientPrincipalIds: [],
          traceId,
          traceparent: traceparent(traceId, parentSpanId),
        },
        maxAttempts: 1,
        availableAt: new Date(Date.now() + 3_600_000),
      },
    });
    const baseline = await harness.collectMetrics();

    const aged = new Date(Date.now() - 2 * 3_600_000);
    await prisma.$executeRaw`UPDATE "inbox_entries" SET "created_at" = ${aged} WHERE "status"::text = 'PENDING'`;
    const registration = await prisma.agentRegistration.findFirstOrThrow({
      where: { principalId: tenant.agent.principalId },
    });
    await prisma.agentRegistration.update({
      where: { id: registration.id },
      data: { lastHeartbeatAt: new Date(Date.now() - 3_600_000) },
    });

    const summary = await deliveryService.runOnce({ workerId: 'obs-worker-gauge' });
    expect(summary.eventsFailed).toBe(1);
    await settle();

    const deadLetterAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: failingEvent.id, action: AUDIT_ACTIONS.OUTBOX_EVENT_DEAD_LETTERED },
    });
    expect(deadLetterAudit?.metadata).toMatchObject({ traceId, eventType: 'message.dispatch' });

    const dispatchSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'message.dispatch' &&
          attrs(span)['relayforge.outbox_event_id'] === failingEvent.id,
      );
    expect(dispatchSpan).toBeDefined();
    expect(dispatchSpan!.spanContext().traceId).toBe(traceId);
    expect(dispatchSpan!.parentSpanContext?.spanId).toBe(parentSpanId);
    expect(dispatchSpan!.status.code).toBe(SpanStatusCode.ERROR);
    expect(attrs(dispatchSpan!)['relayforge.outcome']).toBe('dead_letter');

    const after = await harness.collectMetrics();
    expect(
      counterTotal(after, 'relayforge.outbox.events', {
        event_type: 'message.dispatch',
        outcome: 'dead_letter',
      }) -
        counterTotal(baseline, 'relayforge.outbox.events', {
          event_type: 'message.dispatch',
          outcome: 'dead_letter',
        }),
    ).toBe(1);
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'PENDING' })).toBe(1);
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'RETRY' })).toBe(0);
    expect(gaugeValue(after, 'relayforge.outbox.backlog', { status: 'PROCESSING' })).toBe(0);
    const pendingInbox = await prisma.inboxEntry.count({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
    });
    expect(gaugeValue(after, 'relayforge.inbox.pending')).toBe(pendingInbox);
    expect(gaugeValue(after, 'relayforge.inbox.oldest_pending_age_seconds')).toBeGreaterThanOrEqual(
      7200,
    );
    expect(gaugeValue(after, 'relayforge.agent.heartbeat_age_seconds')).toBeGreaterThanOrEqual(
      3600,
    );
  });

  it('creates artifact finalize and decision spans with outcome metrics and counts policy denies', async () => {
    const baseline = await harness.collectMetrics();

    const bytes = Buffer.from('observability artifact body');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const created = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts`)
      .set(bearer(tenant.admin.token))
      .send({
        name: 'obs.log',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: digest,
      });
    expect(created.status).toBe(201);
    const artifactId = created.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
      bytes,
      'text/plain',
    );
    const finalizeTrace = hex('7a', 16);
    const finalized = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts/${artifactId}/finalize`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(finalizeTrace, hex('8b', 8)));
    expect(finalized.status).toBe(200);
    expect(finalized.body.status).toBe('AVAILABLE');
    await settle();
    const finalizeSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'artifact.finalize' && attrs(span)['relayforge.artifact_id'] === artifactId,
      );
    expect(finalizeSpan).toBeDefined();
    expect(finalizeSpan!.spanContext().traceId).toBe(finalizeTrace);
    expect(attrs(finalizeSpan!)).toMatchObject({
      'relayforge.project_id': tenant.projectId,
      'relayforge.artifact_status': 'AVAILABLE',
      'relayforge.outcome': 'available',
    });

    // Hash mismatch => finalize fails with 409, artifact is REJECTED and the span/metric say rejected.
    const tamperedBytes = Buffer.from(bytes);
    tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
    const rejected = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts`)
      .set(bearer(tenant.admin.token))
      .send({
        name: 'tampered.log',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: digest,
      });
    expect(rejected.status).toBe(201);
    const rejectedId = rejected.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.stagingKeyFor(tenant.projectId, rejectedId),
      tamperedBytes,
      'text/plain',
    );
    const rejectTrace = hex('9d', 16);
    const rejectedFinalize = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts/${rejectedId}/finalize`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(rejectTrace, hex('ae', 8)));
    expect(rejectedFinalize.status).toBe(409);
    await settle();
    const rejectSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'artifact.finalize' && attrs(span)['relayforge.artifact_id'] === rejectedId,
      );
    expect(rejectSpan).toBeDefined();
    expect(rejectSpan!.spanContext().traceId).toBe(rejectTrace);
    expect(rejectSpan!.status.code).toBe(SpanStatusCode.ERROR);
    expect(attrs(rejectSpan!)).toMatchObject({
      'relayforge.outcome': 'rejected',
      'relayforge.finalize_reason': 'HASH_MISMATCH',
    });

    // Decision create + approve spans and resolution metrics.
    const createTrace = hex('bf', 16);
    const decision = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/decisions`)
      .set(bearer(tenant.member.token))
      .set('traceparent', traceparent(createTrace, hex('c1', 8)))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
      });
    expect(decision.status).toBe(201);
    const decisionId = decision.body.id as string;
    const approveTrace = hex('d2', 16);
    const approved = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/decisions/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(approveTrace, hex('e3', 8)))
      .send({ note: 'Approved for observability test' });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('APPROVED');
    await settle();

    const createSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'decision.create' && attrs(span)['relayforge.decision_id'] === decisionId,
      );
    expect(createSpan).toBeDefined();
    expect(createSpan!.spanContext().traceId).toBe(createTrace);
    expect(attrs(createSpan!)).toMatchObject({
      'relayforge.decision_type': 'ack.decision.generic',
      'relayforge.outcome': 'PENDING',
    });
    const resolveSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'decision.resolve' && attrs(span)['relayforge.decision_id'] === decisionId,
      );
    expect(resolveSpan).toBeDefined();
    expect(resolveSpan!.spanContext().traceId).toBe(approveTrace);
    expect(attrs(resolveSpan!)).toMatchObject({
      'relayforge.decision_outcome': 'APPROVED',
      'relayforge.outcome': 'APPROVED',
    });
    expect(
      Number(attrs(resolveSpan!)['relayforge.resolution_latency_seconds']),
    ).toBeGreaterThanOrEqual(0);

    // Policy denial by a viewer lacking work-item manage permission.
    const denied = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.viewer.token))
      .send({ title: 'Viewer cannot create this' });
    expect(denied.status).toBe(403);

    const after = await harness.collectMetrics();
    expect(
      counterTotal(after, 'relayforge.artifact.finalize', { outcome: 'available' }) -
        counterTotal(baseline, 'relayforge.artifact.finalize', { outcome: 'available' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.artifact.finalize', { outcome: 'rejected' }) -
        counterTotal(baseline, 'relayforge.artifact.finalize', { outcome: 'rejected' }),
    ).toBe(1);
    expect(
      histogramCount(after, 'relayforge.artifact.finalize.duration', { outcome: 'available' }) -
        histogramCount(baseline, 'relayforge.artifact.finalize.duration', { outcome: 'available' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.decision.resolutions', { outcome: 'APPROVED' }) -
        counterTotal(baseline, 'relayforge.decision.resolutions', { outcome: 'APPROVED' }),
    ).toBe(1);
    expect(
      histogramCount(after, 'relayforge.decision.approval_latency', { outcome: 'APPROVED' }) -
        histogramCount(baseline, 'relayforge.decision.approval_latency', { outcome: 'APPROVED' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.policy.denies', {
        permission: PERMISSIONS.WORK_ITEM_MANAGE,
        reason: 'ROLE_PERMISSION_MISSING',
      }) -
        counterTotal(baseline, 'relayforge.policy.denies', {
          permission: PERMISSIONS.WORK_ITEM_MANAGE,
          reason: 'ROLE_PERMISSION_MISSING',
        }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('emits verification, GitHub API and webhook spans, and counts unauthorized merges', async () => {
    const baseline = await harness.collectMetrics();
    const projectArtifacts = `/api/v1/projects/${tenant.projectId}/artifacts`;
    const defectsPath = `/api/v1/projects/${tenant.projectId}/defect-cases`;
    const patchesPath = `/api/v1/projects/${tenant.projectId}/patch-proposals`;
    const headSha = 'a'.repeat(40);

    async function uploadArtifact(
      token: string,
      name: string,
      artifactType: string,
      contentType: string,
      bytes: Buffer,
    ): Promise<{ id: string; sha256: string }> {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const created = await api(app)
        .post(projectArtifacts)
        .set(bearer(token))
        .send({ name, artifactType, contentType, sizeBytes: bytes.length, sha256 })
        .expect(201);
      const artifactId = created.body.artifact.id as string;
      storage.putObject(
        ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
        bytes,
        contentType,
      );
      await api(app)
        .post(`${projectArtifacts}/${artifactId}/finalize`)
        .set(bearer(token))
        .expect(200);
      return { id: artifactId, sha256 };
    }

    // Confirmed defect -> patch artifact -> patch proposal.
    const createdCase = await api(app)
      .post(defectsPath)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Checkout crashes on submit', severity: 'HIGH' })
      .expect(201);
    const caseId = createdCase.body.id as string;
    for (const status of ['EVIDENCE_COLLECTION', 'INVESTIGATING']) {
      await api(app)
        .post(`${defectsPath}/${caseId}/status`)
        .set(bearer(tenant.admin.token))
        .send({ status })
        .expect(200);
    }
    const log = await uploadArtifact(
      tenant.admin.token,
      'stack.log',
      'relayforge.engineering.log',
      'text/plain',
      Buffer.from('TypeError: cannot read null'),
    );
    await api(app)
      .post(`${defectsPath}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [log.id] })
      .expect(200);
    await api(app)
      .post(`${defectsPath}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Reproduced',
        rootCauseAnalysis: 'Missing guard',
        evidenceArtifactIds: [log.id],
      })
      .expect(200);
    const patchArtifact = await uploadArtifact(
      tenant.agent.token,
      'fix.patch',
      PATCH_ARTIFACT_TYPE,
      'text/x-diff',
      Buffer.from('diff --git a/a.ts b/a.ts\n+guard();\n'),
    );
    const patch = await api(app)
      .post(patchesPath)
      .set(bearer(tenant.agent.token))
      .send({
        defectCaseId: caseId,
        patchArtifactId: patchArtifact.id,
        repository: 'acme/demo',
        pullRequestNumber: 7,
        targetBranch: 'main',
        baseCommit: 'd'.repeat(40),
        headSha,
        summary: 'Restore null guard',
      });
    expect(patch.status).toBe(201);
    const patchId = patch.body.id as string;

    // Verification spans + metrics (ERROR completion needs no report artifact).
    const startTrace = hex('f4', 16);
    const started = await api(app)
      .post(`${patchesPath}/${patchId}/verifications`)
      .set(bearer(tenant.member.token))
      .set('traceparent', traceparent(startTrace, hex('15', 8)))
      .send({ note: 'Run regression suite' });
    expect(started.status).toBe(201);
    const verificationId = started.body.id as string;
    const completeTrace = hex('26', 16);
    const completed = await api(app)
      .post(`${patchesPath}/${patchId}/verifications/${verificationId}/complete`)
      .set(bearer(tenant.member.token))
      .set('traceparent', traceparent(completeTrace, hex('37', 8)))
      .send({ status: 'ERROR', summary: 'Runner host lost' });
    expect(completed.status).toBe(200);
    expect(completed.body.status).toBe('ERROR');
    await settle();

    const startSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'verification.start' &&
          attrs(span)['relayforge.verification_run_id'] === verificationId,
      );
    expect(startSpan).toBeDefined();
    expect(startSpan!.spanContext().traceId).toBe(startTrace);
    expect(attrs(startSpan!)).toMatchObject({
      'relayforge.patch_proposal_id': patchId,
      'relayforge.outcome': 'PENDING',
    });
    const completeSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'verification.complete' &&
          attrs(span)['relayforge.verification_run_id'] === verificationId,
      );
    expect(completeSpan).toBeDefined();
    expect(completeSpan!.spanContext().traceId).toBe(completeTrace);
    expect(attrs(completeSpan!)).toMatchObject({
      'relayforge.patch_proposal_id': patchId,
      'relayforge.verification_status': 'ERROR',
      'relayforge.outcome': 'ERROR',
    });

    // GitHub API spans + metrics against a local stub (including a rate-limited response).
    let rateLimitedNext = false;
    githubStub = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/repos/acme/demo/pulls/1') {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            number: 1,
            state: 'open',
            merged: false,
            draft: false,
            merge_commit_sha: null,
            head: { sha: headSha },
            base: { ref: 'main', sha: 'd'.repeat(40) },
          }),
        );
        return;
      }
      if (req.method === 'GET' && req.url === '/repos/acme/demo/pulls/2') {
        rateLimitedNext = true;
        res.writeHead(429, { 'x-ratelimit-remaining': '0' });
        res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
        return;
      }
      if (req.method === 'POST' && req.url?.startsWith('/repos/acme/demo/statuses/')) {
        res.writeHead(201);
        res.end(JSON.stringify({ id: 1, state: 'success' }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ message: 'Not Found' }));
    });
    await new Promise<void>((resolve) => githubStub!.listen(0, '127.0.0.1', resolve));
    const stubAddress = githubStub.address();
    const stubPort = typeof stubAddress === 'object' && stubAddress ? stubAddress.port : 0;
    const github = new GitHubService({
      token: 'stub-token',
      apiBaseUrl: `http://127.0.0.1:${stubPort}`,
      webhookSecret: 'stub-webhook-secret',
      allowedRepositories: ['acme/demo'],
      statusContext: 'relayforge/merge-authorization',
      consoleBaseUrl: null,
      timeoutMs: 3000,
    });
    const pr = await github.getPullRequest('acme/demo', 1);
    expect(pr?.headSha).toBe(headSha);
    await github.setCommitStatus('acme/demo', headSha, {
      state: 'success',
      description: 'Authorized',
    });
    expect(rateLimitedNext).toBe(false);
    await expect(github.getPullRequest('acme/demo', 2)).rejects.toThrow(
      'GitHub pull request lookup failed (HTTP 429)',
    );
    expect(rateLimitedNext).toBe(true);

    // Webhook spans: ping + an unauthorized external merge on the PROPOSED patch.
    const webhooks = app.get(GithubWebhookService);
    const pong = await webhooks.process('ping', 'delivery-obs-ping', {}, 'req-obs-ping');
    expect(pong.status).toBe('pong');
    const mergeResult = await webhooks.process(
      'pull_request',
      'delivery-obs-merge-1',
      {
        action: 'closed',
        repository: { full_name: 'acme/demo' },
        pull_request: {
          number: 7,
          state: 'closed',
          merged: true,
          draft: false,
          merge_commit_sha: 'e'.repeat(40),
          head: { sha: headSha },
          base: { ref: 'main', sha: 'd'.repeat(40) },
        },
      },
      'req-obs-merge-1',
    );
    expect(mergeResult).toMatchObject({ status: 'processed', patches: 1 });
    const mergedPatch = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchId } });
    expect(mergedPatch.status).toBe('MERGED_UNAUTHORIZED');
    await settle();

    const githubSpans = harness.spans().filter((span) => span.name.startsWith('github.api '));
    expect(githubSpans.map((span) => span.name)).toEqual(
      expect.arrayContaining(['github.api pull_request.get', 'github.api commit_status.create']),
    );
    const pullSpan = githubSpans.find(
      (span) =>
        span.name === 'github.api pull_request.get' &&
        attrs(span)['http.response.status_code'] === 200,
    );
    expect(pullSpan).toBeDefined();
    expect(pullSpan!.kind).toBe(SpanKind.CLIENT);
    expect(attrs(pullSpan!)).toMatchObject({
      'http.request.method': 'GET',
      'relayforge.github_operation': 'pull_request.get',
      'relayforge.github_path': '/repos/acme/demo/pulls/1',
      'relayforge.outcome': 'success',
    });
    expect(pullSpan!.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    const rateLimitedSpan = githubSpans.find(
      (span) =>
        span.name === 'github.api pull_request.get' &&
        attrs(span)['http.response.status_code'] === 429,
    );
    expect(rateLimitedSpan).toBeDefined();
    expect(rateLimitedSpan!.status.code).toBe(SpanStatusCode.ERROR);
    expect(attrs(rateLimitedSpan!)['relayforge.github_rate_limited']).toBe(true);

    const pingSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'github.webhook' &&
          attrs(span)['relayforge.github_delivery_id'] === 'delivery-obs-ping',
      );
    expect(pingSpan).toBeDefined();
    expect(attrs(pingSpan!)).toMatchObject({
      'relayforge.github_event': 'ping',
      'relayforge.webhook_result': 'pong',
    });
    const mergeSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'github.webhook' &&
          attrs(span)['relayforge.github_delivery_id'] === 'delivery-obs-merge-1',
      );
    expect(mergeSpan).toBeDefined();
    expect(attrs(mergeSpan!)).toMatchObject({
      'relayforge.github_event': 'pull_request',
      'relayforge.github_action': 'closed',
      'relayforge.webhook_result': 'processed',
      'relayforge.patches_touched': 1,
    });

    // Policy denied audit from the webhook's merge path is separate from metrics;
    // verify the HTTP-level verification + github metrics and the unauthorized merge counter.
    const after = await harness.collectMetrics();
    expect(
      counterTotal(after, 'relayforge.verification.runs', { status: 'ERROR' }) -
        counterTotal(baseline, 'relayforge.verification.runs', { status: 'ERROR' }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      histogramCount(after, 'relayforge.verification.duration', { status: 'ERROR' }) -
        histogramCount(baseline, 'relayforge.verification.duration', { status: 'ERROR' }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      counterTotal(after, 'relayforge.github.requests', {
        operation: 'pull_request.get',
        outcome: 'success',
        status_class: '2xx',
      }) -
        counterTotal(baseline, 'relayforge.github.requests', {
          operation: 'pull_request.get',
          outcome: 'success',
          status_class: '2xx',
        }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.github.requests', {
        operation: 'pull_request.get',
        outcome: 'error',
        status_class: '4xx',
      }) -
        counterTotal(baseline, 'relayforge.github.requests', {
          operation: 'pull_request.get',
          outcome: 'error',
          status_class: '4xx',
        }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.github.requests', {
        operation: 'commit_status.create',
        outcome: 'success',
        status_class: '2xx',
      }) -
        counterTotal(baseline, 'relayforge.github.requests', {
          operation: 'commit_status.create',
          outcome: 'success',
          status_class: '2xx',
        }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.github.rate_limited', { operation: 'pull_request.get' }) -
        counterTotal(baseline, 'relayforge.github.rate_limited', { operation: 'pull_request.get' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.merge.unauthorized') -
        counterTotal(baseline, 'relayforge.merge.unauthorized'),
    ).toBe(1);

    githubStub.closeAllConnections?.();
    await new Promise<void>((resolve) => githubStub!.close(() => resolve()));
    githubStub = null;
  });

  it('emits work item and execution spans and lease metrics', async () => {
    const baseline = await harness.collectMetrics();

    const createdItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(hex('48', 16), hex('59', 8)))
      .send({ title: 'Observable work item' });
    expect(createdItem.status).toBe(201);
    const workItemId = createdItem.body.id as string;
    await settle();
    const createItemSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'work_item.create' && attrs(span)['relayforge.work_item_id'] === workItemId,
      );
    expect(createItemSpan).toBeDefined();
    expect(createItemSpan!.spanContext().traceId).toBe(hex('48', 16));
    expect(attrs(createItemSpan!)['relayforge.outcome']).toBe('OPEN');

    const updateTrace = hex('6a', 16);
    const updated = await api(app)
      .patch(`/api/v1/projects/${tenant.projectId}/work-items/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .set('traceparent', traceparent(updateTrace, hex('7b', 8)))
      .send({ title: 'Observable work item (updated)' });
    expect(updated.status).toBe(200);
    await settle();
    const updateSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'work_item.update' && attrs(span)['relayforge.work_item_id'] === workItemId,
      );
    expect(updateSpan).toBeDefined();
    expect(updateSpan!.spanContext().traceId).toBe(updateTrace);

    // Start / renew / complete an execution as the agent (lease fencing token 1).
    const execStartTrace = hex('8c', 16);
    const execution = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .set('traceparent', traceparent(execStartTrace, hex('9d', 8)))
      .send({ leaseTtlSeconds: 600 });
    expect(execution.status).toBe(201);
    const executionId = execution.body.id as string;
    const fencingToken = execution.body.lease.fencingToken as number;
    expect(fencingToken).toBe(1);
    const renewTrace = hex('ae', 16);
    const renewed = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/executions/${executionId}/lease/renew`)
      .set(bearer(tenant.agent.token))
      .set('traceparent', traceparent(renewTrace, hex('bf', 8)))
      .send({ fencingToken, leaseTtlSeconds: 600 });
    expect(renewed.status).toBe(200);
    const completeTrace = hex('c0', 16);
    const completed = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/executions/${executionId}/complete`)
      .set(bearer(tenant.agent.token))
      .set('traceparent', traceparent(completeTrace, hex('d1', 8)))
      .send({ fencingToken, result: { ok: true } });
    expect(completed.status).toBe(200);
    await settle();

    const execStartSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'execution.start' && attrs(span)['relayforge.execution_id'] === executionId,
      );
    expect(execStartSpan).toBeDefined();
    expect(execStartSpan!.spanContext().traceId).toBe(execStartTrace);
    expect(attrs(execStartSpan!)).toMatchObject({
      'relayforge.project_id': tenant.projectId,
      'relayforge.work_item_id': workItemId,
      'relayforge.outcome': 'RUNNING',
    });
    const renewSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'execution.renew' && attrs(span)['relayforge.execution_id'] === executionId,
      );
    expect(renewSpan?.spanContext().traceId).toBe(renewTrace);
    const completeSpan = harness
      .spans()
      .find(
        (span) =>
          span.name === 'execution.complete' &&
          attrs(span)['relayforge.execution_id'] === executionId,
      );
    expect(completeSpan?.spanContext().traceId).toBe(completeTrace);
    expect(attrs(completeSpan!)['relayforge.outcome']).toBe('SUCCEEDED');

    // Stale fencing token => 409 + stale-completion metric + error span.
    const secondItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Stale lease item' })
      .expect(201);
    const secondExecution = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items/${secondItem.body.id}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 600 });
    expect(secondExecution.status).toBe(201);
    const staleTrace = hex('e2', 16);
    const stale = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/executions/${secondExecution.body.id}/complete`)
      .set(bearer(tenant.agent.token))
      .set('traceparent', traceparent(staleTrace, hex('f3', 8)))
      .send({ fencingToken: 99, result: {} });
    expect(stale.status).toBe(409);
    await settle();
    const staleSpan = harness
      .spans()
      .find(
        (span) => span.name === 'execution.complete' && span.spanContext().traceId === staleTrace,
      );
    expect(staleSpan).toBeDefined();
    expect(staleSpan!.status.code).toBe(SpanStatusCode.ERROR);

    // Expired lease => sweep span + lease expiration metric.
    const lease = await prisma.lease.findFirstOrThrow({
      where: { executionId: secondExecution.body.id },
    });
    await prisma.lease.update({
      where: { id: lease.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const executions = app.get(ExecutionsService);
    const expiredCount = await executions.expireDueLeases();
    expect(expiredCount).toBeGreaterThanOrEqual(1);
    await settle();
    const expireSpan = harness
      .spans()
      .find(
        (span) => span.name === 'lease.expire' && attrs(span)['relayforge.lease_id'] === lease.id,
      );
    expect(expireSpan).toBeDefined();
    expect(attrs(expireSpan!)['relayforge.outcome']).toBe('expired');

    const after = await harness.collectMetrics();
    expect(
      counterTotal(after, 'relayforge.execution.stale_completions') -
        counterTotal(baseline, 'relayforge.execution.stale_completions'),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.execution.lease_expirations') -
        counterTotal(baseline, 'relayforge.execution.lease_expirations'),
    ).toBeGreaterThanOrEqual(1);
  });

  it('exposes agent online, work item and execution status gauges and closure counters (OBS-02)', async () => {
    const baseline = await harness.collectMetrics();

    const doneItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'OBS closure done' });
    expect(doneItem.status).toBe(201);
    await api(app)
      .patch(`/api/v1/projects/${tenant.projectId}/work-items/${doneItem.body.id}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'DONE' })
      .expect(200);

    const cancelledItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'OBS closure cancelled' });
    expect(cancelledItem.status).toBe(201);
    await api(app)
      .patch(`/api/v1/projects/${tenant.projectId}/work-items/${cancelledItem.body.id}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'CANCELLED' })
      .expect(200);

    const succeededItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'OBS execution succeeded' });
    const succeededExecution = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items/${succeededItem.body.id}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 600 });
    expect(succeededExecution.status).toBe(201);
    await api(app)
      .post(
        `/api/v1/projects/${tenant.projectId}/executions/${succeededExecution.body.id}/complete`,
      )
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1, result: { ok: true } })
      .expect(200);

    const failedItem = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'OBS execution failed' });
    const failedExecution = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/work-items/${failedItem.body.id}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 600 });
    expect(failedExecution.status).toBe(201);
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/executions/${failedExecution.body.id}/fail`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1, error: 'OBS simulated agent failure' })
      .expect(200);

    await prisma.agentRegistration.updateMany({
      where: { principalId: tenant.agent.principalId },
      data: { lastHeartbeatAt: new Date() },
    });
    await settle();
    const after = await harness.collectMetrics();

    const activeRegistrations = await prisma.agentRegistration.findMany({
      where: { status: 'ACTIVE', lastHeartbeatAt: { not: null } },
      select: { heartbeatIntervalSeconds: true, lastHeartbeatAt: true },
    });
    const expectedOnline = activeRegistrations.filter((registration) => {
      const last = registration.lastHeartbeatAt?.getTime() ?? 0;
      return Date.now() - last <= registration.heartbeatIntervalSeconds * 2 * 1000;
    }).length;
    expect(expectedOnline).toBeGreaterThanOrEqual(1);
    expect(gaugeValue(after, 'relayforge.agent.online')).toBe(expectedOnline);

    expect(gaugeValue(after, 'relayforge.work_items', { status: 'DONE' })).toBe(
      await prisma.workItem.count({ where: { status: 'DONE' } }),
    );
    expect(gaugeValue(after, 'relayforge.work_items', { status: 'CANCELLED' })).toBe(
      await prisma.workItem.count({ where: { status: 'CANCELLED' } }),
    );
    expect(gaugeValue(after, 'relayforge.executions', { status: 'SUCCEEDED' })).toBe(
      await prisma.execution.count({ where: { status: 'SUCCEEDED' } }),
    );
    expect(gaugeValue(after, 'relayforge.executions', { status: 'FAILED' })).toBe(
      await prisma.execution.count({ where: { status: 'FAILED' } }),
    );

    expect(
      counterTotal(after, 'relayforge.work_item.closures', { outcome: 'done' }) -
        counterTotal(baseline, 'relayforge.work_item.closures', { outcome: 'done' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.work_item.closures', { outcome: 'cancelled' }) -
        counterTotal(baseline, 'relayforge.work_item.closures', { outcome: 'cancelled' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.execution.completions', { outcome: 'succeeded' }) -
        counterTotal(baseline, 'relayforge.execution.completions', { outcome: 'succeeded' }),
    ).toBe(1);
    expect(
      counterTotal(after, 'relayforge.execution.completions', { outcome: 'failed' }) -
        counterTotal(baseline, 'relayforge.execution.completions', { outcome: 'failed' }),
    ).toBe(1);

    // A stale heartbeat removes the agent from the online gauge.
    await prisma.agentRegistration.updateMany({
      where: { principalId: tenant.agent.principalId },
      data: { lastHeartbeatAt: new Date(Date.now() - 3_600_000) },
    });
    const stale = await harness.collectMetrics();
    expect(gaugeValue(stale, 'relayforge.agent.online')).toBe(expectedOnline - 1);
  });
});
