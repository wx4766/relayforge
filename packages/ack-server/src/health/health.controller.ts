import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import type { RequestWithId } from '../common/request-id.middleware';
import { HealthService } from './health.service';
import {
  HEALTH_SERVICE_VERSION,
  resolveHealthServiceName,
  type DependencyCheck,
  type ReadinessCheck,
  type WorkerHealth,
  type WorkerHealthThresholds,
} from './health.types';

export type { WorkerHealth, WorkerHealthThresholds };

export interface HealthResponse {
  status: 'ok';
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
}

export interface LivenessResponse extends HealthResponse {
  uptimeSeconds: number;
}

export interface ReadinessResponse {
  status: 'ok' | 'unavailable';
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
  checks: {
    database: ReadinessCheck;
    migrations: ReadinessCheck;
  };
}

export interface HealthDependenciesResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
  dependencies: {
    database: DependencyCheck;
    objectStorage: DependencyCheck;
    github: DependencyCheck;
  };
}

export interface WorkerHealthResponse {
  status: 'ok' | 'degraded' | 'unavailable';
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
  worker?: WorkerHealth;
  thresholds?: WorkerHealthThresholds;
  detail?: string;
}

function base(req: Request): Omit<HealthResponse, 'status'> {
  return {
    service: resolveHealthServiceName(),
    version: HEALTH_SERVICE_VERSION,
    timestamp: new Date().toISOString(),
    requestId: (req as RequestWithId).requestId,
  };
}

/**
 * Public health surface (Phase 4):
 * - `/health` legacy liveness envelope (unchanged);
 * - `/health/live` process liveness (no dependencies);
 * - `/health/ready` readiness (database + migration state; 503 when not ready);
 * - `/health/dependencies` diagnostic view of DB / object storage / GitHub;
 * - `/health/worker` queue backlog, DLQ counts, last success and lease health.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Public()
  @Get()
  getHealth(@Req() req: Request): HealthResponse {
    return { status: 'ok', ...base(req) };
  }

  @Public()
  @Get('live')
  getLiveness(@Req() req: Request): LivenessResponse {
    return { status: 'ok', ...base(req), uptimeSeconds: Math.round(process.uptime()) };
  }

  @Public()
  @Get('ready')
  async getReadiness(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReadinessResponse> {
    const readiness = await this.health.readiness();
    res.status(readiness.ready ? 200 : 503);
    return {
      status: readiness.ready ? 'ok' : 'unavailable',
      ...base(req),
      checks: readiness.checks,
    };
  }

  @Public()
  @Get('dependencies')
  async getDependencies(@Req() req: Request): Promise<HealthDependenciesResponse> {
    const probe = await this.health.dependencies();
    return { status: probe.status, ...base(req), dependencies: probe.dependencies };
  }

  @Public()
  @Get('worker')
  async getWorkerHealth(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkerHealthResponse> {
    const health = await this.health.workerHealth();
    if (health.status === 'unavailable') res.status(503);
    return {
      status: health.status,
      ...base(req),
      ...(health.detail ? { detail: health.detail } : {}),
      ...(health.worker ? { worker: health.worker } : {}),
      ...(health.thresholds ? { thresholds: health.thresholds } : {}),
    };
  }
}
