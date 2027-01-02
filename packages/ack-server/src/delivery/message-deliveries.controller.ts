import { Controller, Get, Param, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { DeliveryService, type DeliveryList } from './delivery.service';

@Controller('projects/:projectId/messages')
export class MessageDeliveriesController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get(':messageId/deliveries')
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Req() req: Request,
  ): Promise<DeliveryList> {
    return this.delivery.listMessageDeliveries(actor, projectId, messageId, getRequestContext(req));
  }
}
