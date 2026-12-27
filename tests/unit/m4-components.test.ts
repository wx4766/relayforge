import { describe, expect, it } from 'vitest';
import {
  DECISION_TYPES,
  HUMAN_ONLY_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLE_DEFINITIONS,
  SYSTEM_ROLES,
  WORKFLOW_DEFINITIONS,
} from '@relayforge/ack-core';
import { WorkflowRegistry } from '../../applications/relayforge-engineering/backend/src/work/workflow-registry.service';
import {
  assertIdentifierName,
  assertJsonBudget,
} from '../../applications/relayforge-engineering/backend/src/work/validation';

describe('M4 permission baseline in @relayforge/ack-core', () => {
  it('exposes 39 permissions and 78 role grants with M4/M5 project mappings', () => {
    expect(Object.keys(PERMISSIONS)).toHaveLength(39);
    const grants = SYSTEM_ROLE_DEFINITIONS.reduce((sum, role) => sum + role.permissions.length, 0);
    expect(grants).toBe(78);
    const role = (key: string) =>
      SYSTEM_ROLE_DEFINITIONS.find((entry) => entry.key === key)?.permissions ?? [];
    const admin = role(SYSTEM_ROLES.PROJECT_ADMIN);
    const member = role(SYSTEM_ROLES.PROJECT_MEMBER);
    const viewer = role(SYSTEM_ROLES.PROJECT_VIEWER);
    expect(admin).toEqual(
      expect.arrayContaining([
        PERMISSIONS.WORK_ITEM_MANAGE,
        PERMISSIONS.EXECUTION_MANAGE,
        PERMISSIONS.SESSION_MANAGE,
        PERMISSIONS.WORKFLOW_MANAGE,
        PERMISSIONS.DECISION_REQUEST,
        PERMISSIONS.DECISION_DECIDE,
      ]),
    );
    expect(member).toContain(PERMISSIONS.EXECUTION_MANAGE);
    expect(member).toContain(PERMISSIONS.DECISION_REQUEST);
    expect(member).not.toContain(PERMISSIONS.DECISION_DECIDE);
    expect(viewer).toContain(PERMISSIONS.WORK_ITEM_READ);
    expect(viewer).toContain(PERMISSIONS.DECISION_READ);
    expect(viewer).not.toContain(PERMISSIONS.WORK_ITEM_MANAGE);
    expect(viewer).not.toContain(PERMISSIONS.EXECUTION_MANAGE);
  });

  it('keeps decision approval human-only while execution and workflow management stay agent-capable', () => {
    expect(HUMAN_ONLY_PERMISSIONS).toContain(PERMISSIONS.DECISION_DECIDE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.EXECUTION_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.WORKFLOW_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.SESSION_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.WORK_ITEM_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.DECISION_REQUEST);
  });
});

describe('WorkflowRegistry', () => {
  it('exposes sorted built-in controlled-step definitions', () => {
    const registry = new WorkflowRegistry();
    const definitions = registry.list();
    expect(definitions.map((definition) => definition.key)).toEqual([
      WORKFLOW_DEFINITIONS.APPROVAL_GATE.key,
      WORKFLOW_DEFINITIONS.EVENT_GATE.key,
    ]);
    expect(definitions[0]).toMatchObject({
      version: '1.0',
      stepType: 'REQUEST_DECISION',
    });
    expect(definitions[1]).toMatchObject({
      version: '1.0',
      stepType: 'WAIT_FOR_EVENT',
    });
    const approval = registry.resolve(
      WORKFLOW_DEFINITIONS.APPROVAL_GATE.key,
      WORKFLOW_DEFINITIONS.APPROVAL_GATE.version,
    );
    expect(approval?.initialStep).toEqual({
      type: 'REQUEST_DECISION',
      decisionType: DECISION_TYPES.APPROVAL,
      action: WORKFLOW_DEFINITIONS.APPROVAL_ACTION,
    });
    const gate = registry.resolve(
      WORKFLOW_DEFINITIONS.EVENT_GATE.key,
      WORKFLOW_DEFINITIONS.EVENT_GATE.version,
    );
    expect(gate?.initialStep).toEqual({
      type: 'WAIT_FOR_EVENT',
      eventName: WORKFLOW_DEFINITIONS.EVENT_GATE_EVENT,
    });
    expect(registry.resolve(WORKFLOW_DEFINITIONS.EVENT_GATE.key, '9.9')).toBeNull();
  });

  it('rejects duplicate registration and supports code-registered definitions', () => {
    const registry = new WorkflowRegistry();
    expect(() =>
      registry.register({
        key: WORKFLOW_DEFINITIONS.EVENT_GATE.key,
        version: WORKFLOW_DEFINITIONS.EVENT_GATE.version,
        description: 'duplicate',
        initialStep: { type: 'COMPLETE' },
      }),
    ).toThrow(/already registered/);
    registry.register({
      key: 'ack.workflow.custom-check',
      version: '1.2',
      description: 'Custom test definition',
      initialStep: { type: 'COMPLETE' },
    });
    expect(registry.resolve('ack.workflow.custom-check', '1.2')?.initialStep).toEqual({
      type: 'COMPLETE',
    });
    expect(registry.list().length).toBe(3);
  });
});

describe('M4 validation helpers', () => {
  it('validates namespaced identifiers', () => {
    expect(assertIdentifierName(' ack.workflow.complete ', 'action')).toBe('ack.workflow.complete');
    for (const bad of ['', '   ', 'ab', 'Upper.Case', 'bad space', 'x'.repeat(129)]) {
      expect(() => assertIdentifierName(bad, 'action'), bad).toThrow();
    }
  });

  it('enforces JSON object budgets', () => {
    expect(() => assertJsonBudget(undefined, 64, 'payload')).not.toThrow();
    expect(() => assertJsonBudget({ ok: true }, 64, 'payload')).not.toThrow();
    expect(() => assertJsonBudget([1, 2], 64, 'payload')).toThrow();
    expect(() => assertJsonBudget(null, 64, 'payload')).toThrow();
    expect(() => assertJsonBudget({ text: 'x'.repeat(100) }, 64, 'payload')).toThrow();
  });
});
