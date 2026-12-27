import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module';
import { DecisionsController } from './decisions.controller';
import { DecisionsService } from './decisions.service';
import { ExecutionsController } from './executions.controller';
import { ExecutionsService } from './executions.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { WorkItemsController } from './work-items.controller';
import { WorkItemsService } from './work-items.service';
import { WorkflowRegistry } from './workflow-registry.service';
import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';

@Module({
  imports: [DeliveryModule],
  controllers: [
    WorkItemsController,
    ExecutionsController,
    SessionsController,
    WorkflowsController,
    DecisionsController,
  ],
  providers: [
    WorkItemsService,
    ExecutionsService,
    SessionsService,
    WorkflowRegistry,
    WorkflowsService,
    DecisionsService,
  ],
  exports: [ExecutionsService, DecisionsService, WorkflowRegistry],
})
export class WorkModule {}
