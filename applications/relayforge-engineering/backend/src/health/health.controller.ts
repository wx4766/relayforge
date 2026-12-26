import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator';
import type { RequestWithId } from '../common/request-id.middleware';

const SERVICE_NAME = 'relayforge-engineering-backend';
const SERVICE_VERSION = '0.1.0';

export interface HealthResponse {
  status: 'ok';
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
}

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  getHealth(@Req() req: Request): HealthResponse {
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      timestamp: new Date().toISOString(),
      requestId: (req as RequestWithId).requestId,
    };
  }
}
