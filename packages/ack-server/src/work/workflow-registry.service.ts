import { Injectable } from '@nestjs/common';
import { DECISION_TYPES, WORKFLOW_DEFINITIONS } from '@relayforge/ack-core';

export type WorkflowStep =
  | { type: 'REQUEST_DECISION'; decisionType: string; action: string }
  | { type: 'WAIT_FOR_EVENT'; eventName: string }
  | { type: 'COMPLETE' };

export interface RegisteredWorkflowDefinition {
  key: string;
  version: string;
  description: string;
  initialStep: WorkflowStep;
}

export interface WorkflowDefinitionSummary {
  key: string;
  version: string;
  description: string;
  stepType: WorkflowStep['type'];
}

/**
 * Build-time workflow definition registry (docs/architecture/05 §7.3).
 * First-phase workflows use controlled step types and code registration; domain
 * packs register their own definitions in later milestones (M6-M7). No runtime
 * code loading or arbitrary DSL is supported.
 */
@Injectable()
export class WorkflowRegistry {
  private readonly definitions = new Map<string, RegisteredWorkflowDefinition>();

  constructor() {
    this.register({
      key: WORKFLOW_DEFINITIONS.APPROVAL_GATE.key,
      version: WORKFLOW_DEFINITIONS.APPROVAL_GATE.version,
      description: 'Wait for a human decision bound to the work item, then complete or fail',
      initialStep: {
        type: 'REQUEST_DECISION',
        decisionType: DECISION_TYPES.APPROVAL,
        action: WORKFLOW_DEFINITIONS.APPROVAL_ACTION,
      },
    });
    this.register({
      key: WORKFLOW_DEFINITIONS.EVENT_GATE.key,
      version: WORKFLOW_DEFINITIONS.EVENT_GATE.version,
      description: 'Wait for an external event, then complete',
      initialStep: {
        type: 'WAIT_FOR_EVENT',
        eventName: WORKFLOW_DEFINITIONS.EVENT_GATE_EVENT,
      },
    });
  }

  register(definition: RegisteredWorkflowDefinition): void {
    const id = `${definition.key}@${definition.version}`;
    if (this.definitions.has(id)) {
      throw new Error(`Workflow definition already registered: ${id}`);
    }
    this.definitions.set(id, definition);
  }

  resolve(key: string, version: string): RegisteredWorkflowDefinition | null {
    return this.definitions.get(`${key}@${version}`) ?? null;
  }

  list(): WorkflowDefinitionSummary[] {
    return [...this.definitions.values()]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.version.localeCompare(b.version)))
      .map((definition) => ({
        key: definition.key,
        version: definition.version,
        description: definition.description,
        stepType: definition.initialStep.type,
      }));
  }
}
