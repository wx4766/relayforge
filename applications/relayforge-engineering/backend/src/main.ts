import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadLocalEnv } from './env';

async function bootstrap(): Promise<void> {
  loadLocalEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);
  // Optional single-origin hosting of the built console (Phase 2, D-03). The
  // console uses hash routing, so no SPA rewrite middleware is required.
  const frontendDist = process.env.FRONTEND_DIST_DIR;
  if (frontendDist) {
    const resolved = resolve(process.cwd(), frontendDist);
    if (existsSync(resolve(resolved, 'index.html'))) {
      app.useStaticAssets(resolved);
      console.log(`Serving console assets from ${resolved}`);
    } else {
      console.warn(`FRONTEND_DIST_DIR set but no index.html found at ${resolved}`);
    }
  }
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`RelayForge backend listening on http://0.0.0.0:${port}/api/v1`);
}

void bootstrap();
