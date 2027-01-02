/**
 * @relayforge/ack-server — reusable, domain-agnostic ACK NestJS runtime.
 * Hosts compose `AckServerModule.forRoot()` with their own Domain Packs.
 * No import from `applications/**` or `domain-packs/**` is permitted (ADR-0022 R8).
 */
export { AckServerModule, type AckServerModuleOptions } from './ack-server.module';
export { configureAckServerApp } from './app.setup';
export {
  bootstrapInitialAdmin,
  type BootstrapInput,
  type BootstrapResult,
} from './bootstrap/bootstrap-admin';
export { HEALTH_GITHUB_PROBE, type ExternalDependencyProbe } from './health/health-probe';
export {
  HealthService,
  healthCheckTimeoutMs,
  workerHealthThresholds,
} from './health/health.service';
export { resolveHealthServiceName } from './health/health.types';
export { HealthModule } from './health/health.module';
export { PrismaModule } from './prisma/prisma.module';
export { PrismaService } from './prisma/prisma.service';
export { ArtifactsModule } from './artifacts/artifacts.module';
export { ArtifactsService } from './artifacts/artifacts.service';
export { OBJECT_STORAGE, type ObjectStorage } from './artifacts/storage/object-storage';
export { InMemoryObjectStorage } from './artifacts/storage/in-memory-object-storage';
export { StorageModule } from './artifacts/storage/storage.module';
export { DeliveryModule } from './delivery/delivery.module';
export { DeliveryService, resolveWorkerLeaseSeconds } from './delivery/delivery.service';
export { DecisionsService } from './work/decisions.service';
export { ExecutionsService } from './work/executions.service';
export { RateLimitService } from './common/rate-limit.service';
export {
  DecisionPolicyModule,
  DecisionPolicyRegistry,
  DecisionPolicyStaleError,
  type DecisionResolutionInput,
} from './common/decision-policy';
export { apiError } from './common/api-error';
export type { AuthenticatedPrincipal } from './common/auth-principal';
export {
  CurrentPrincipal,
  getRequestContext,
  type RequestContext,
} from './common/decorators/current-principal.decorator';
export { Public } from './common/decorators/public.decorator';
export { IdempotencyService } from './common/idempotency.service';
export { EMAIL_PATTERN, SLUG_PATTERN } from './common/patterns';
export { toDecision } from './common/serializers';
export { UuidPipe } from './common/uuid.pipe';
export { SkipIfUndefined } from './common/validation';
export { ObservabilityModule } from './observability/observability.module';
export { createJsonLogger } from './observability/logger';
export { shutdownTelemetry, startTelemetry } from './observability/telemetry';
export {
  recordGitHubRateLimited,
  recordGitHubRequest,
  recordUnauthorizedMerge,
  recordVerification,
} from './observability/metrics';
export { withSpan } from './observability/tracing';
export { AuthModule } from './auth/auth.module';
export { assertPasswordPolicy } from './auth/password-policy';
export { AuditModule } from './audit/audit.module';
export { AuditService } from './audit/audit.service';
export { PolicyModule } from './policy/policy.module';
export { PolicyService, type ProjectScope } from './policy/policy.service';
export { MessagingModule } from './messaging/messaging.module';
export { MessageSchemaRegistry } from './messaging/schema-registry.service';
