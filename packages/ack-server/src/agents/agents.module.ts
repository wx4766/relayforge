import { Module } from '@nestjs/common';
import { AgentsAdminController } from './agents-admin.controller';
import { AgentsSelfController } from './agents-self.controller';
import { AgentsService } from './agents.service';
import { ProjectAgentsController } from './project-agents.controller';

@Module({
  controllers: [AgentsSelfController, AgentsAdminController, ProjectAgentsController],
  providers: [AgentsService],
})
export class AgentsModule {}
