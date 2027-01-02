import 'reflect-metadata';
import type { DynamicModule, INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AckServerModule,
  ArtifactsService,
  DeliveryService,
  HEALTH_GITHUB_PROBE,
  configureAckServerApp,
  type ExternalDependencyProbe,
} from '@relayforge/ack-server';

const hostGithubProbe: ExternalDependencyProbe = {
  enabled: () => true,
  checkHealth: async () => ({ ok: true }),
};

const HostWithGithubProbeModule: DynamicModule = {
  module: class HostWithGithubProbeModule {},
  global: true,
  providers: [{ provide: HEALTH_GITHUB_PROBE, useValue: hostGithubProbe }],
  exports: [HEALTH_GITHUB_PROBE],
};

async function bootHost(hostImports: DynamicModule[]): Promise<{
  app: INestApplication;
  moduleRef: TestingModule;
}> {
  const moduleRef = await Test.createTestingModule({
    imports: [AckServerModule.forRoot({ imports: hostImports })],
  }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureAckServerApp(app);
  await app.init();
  return { app, moduleRef };
}

describe('AckServerModule.forRoot minimal Host contract (ADR-0022 E2-A)', () => {
  const running: INestApplication[] = [];

  afterEach(async () => {
    while (running.length > 0) {
      await running.pop()?.close();
    }
  });

  it('boots without the engineering backend and reports github probe as disabled', async () => {
    const { app, moduleRef } = await bootHost([]);
    running.push(app);

    const live = await request(app.getHttpServer()).get('/api/v1/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');

    const dependencies = await request(app.getHttpServer()).get('/api/v1/health/dependencies');
    expect(dependencies.status).toBe(200);
    expect(dependencies.body.dependencies.github).toEqual({
      status: 'disabled',
      detail: 'GitHub integration is not configured',
    });
    expect(moduleRef.get(DeliveryService)).toBeInstanceOf(DeliveryService);
    expect(moduleRef.get(ArtifactsService)).toBeInstanceOf(ArtifactsService);
  });

  it('accepts a Host-provided external dependency probe without importing domain code', async () => {
    const { app } = await bootHost([HostWithGithubProbeModule]);
    running.push(app);

    const dependencies = await request(app.getHttpServer()).get('/api/v1/health/dependencies');
    expect(dependencies.status).toBe(200);
    expect(dependencies.body.dependencies.github.status).toBe('ok');
  });
});
