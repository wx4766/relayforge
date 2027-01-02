// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalsPage } from './ApprovalsPage';
import { invalidateQuery } from '../lib/query';
import type { Decision, Organization, Project, ProjectMember } from '../lib/types';

const apiMock = vi.hoisted(() => ({
  listDecisions: vi.fn(),
  listDefectCases: vi.fn(),
  listProjectMembers: vi.fn(),
  listPatchProposals: vi.fn(),
  approveDecision: vi.fn(),
  rejectDecision: vi.fn(),
}));
vi.mock('../lib/api', () => ({
  api: apiMock,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : '请求失败'),
}));
vi.mock('../lib/directory', () => ({
  usePrincipalDirectory: () => ({ name: (id: string) => `用户 ${id.slice(0, 6)}` }),
}));
vi.mock('../lib/toast', () => ({ useToast: () => ({ notify: vi.fn() }) }));

const ORGANIZATION = { id: '11111111-1111-4111-8111-111111111111' } as Organization;
const PROJECT = { id: '22222222-2222-4222-8222-222222222222' } as Project;
const ME = '33333333-3333-4333-8333-333333333333';
const REQUESTER = '44444444-4444-4444-8444-444444444444';
const DECISION_ID = '55555555-5555-4555-8555-555555555555';
const NOW = '2027-01-02T10:00:00.000Z';

const DECISION = {
  id: DECISION_ID,
  title: '批准合并授权',
  decisionType: 'relayforge.engineering.merge-authorization',
  action: 'relayforge.engineering.merge.approve',
  resourceType: 'patch_proposal',
  resourceId: '66666666-6666-4666-8666-666666666666',
  requestedByPrincipalId: REQUESTER,
  status: 'PENDING',
  reason: '补丁已通过自动化验证',
  createdAt: NOW,
  expiresAt: '2027-01-03T10:00:00.000Z',
  payload: {},
} as unknown as Decision;

function member(principalId: string, roleKey: string): ProjectMember {
  return { principalId, roleKey, revokedAt: null } as unknown as ProjectMember;
}

function renderApprovals() {
  return render(
    <ApprovalsPage organization={ORGANIZATION} project={PROJECT} currentPrincipalId={ME} />,
  );
}

async function expectNoSeriousA11yIssues(container: HTMLElement) {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  expect(
    results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(', ')}`),
  ).toEqual([]);
}

describe('H2 — console permission states, empty/error states and key interactions', () => {
  beforeEach(() => {
    invalidateQuery();
    apiMock.listDecisions.mockReset().mockResolvedValue([DECISION]);
    apiMock.listDefectCases.mockReset().mockResolvedValue([]);
    apiMock.listProjectMembers
      .mockReset()
      .mockResolvedValue([member(ME, 'PROJECT_ADMIN'), member(REQUESTER, 'PROJECT_MEMBER')]);
    apiMock.listPatchProposals.mockReset().mockResolvedValue([]);
    apiMock.approveDecision.mockReset().mockResolvedValue(undefined);
    apiMock.rejectDecision.mockReset().mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it('enables admin approval and submits the decision with the entered reason', async () => {
    const { container } = renderApprovals();
    const approve = await screen.findByRole('button', { name: '通过' });
    expect(approve).toBeEnabled();
    await expectNoSeriousA11yIssues(container);

    await userEvent.type(screen.getByPlaceholderText('记录批准或拒绝的理由'), '已复核快照哈希');
    await userEvent.click(approve);
    await waitFor(() =>
      expect(apiMock.approveDecision).toHaveBeenCalledWith(
        PROJECT.id,
        DECISION_ID,
        '已复核快照哈希',
      ),
    );
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('审批已通过'));
  });

  it('disables approval for PROJECT_MEMBER and for principals without project membership', async () => {
    apiMock.listProjectMembers.mockResolvedValue([member(ME, 'PROJECT_MEMBER')]);
    const { container, unmount } = renderApprovals();
    expect(await screen.findByText(/没有审批权限/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通过' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeDisabled();
    await expectNoSeriousA11yIssues(container);
    unmount();

    invalidateQuery();
    apiMock.listProjectMembers.mockResolvedValue([member(REQUESTER, 'PROJECT_ADMIN')]);
    renderApprovals();
    expect(await screen.findByText(/无法在此项目执行裁决/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通过' })).toBeDisabled();
  });

  it('enforces separation of duties for a self-requested decision', async () => {
    apiMock.listDecisions.mockResolvedValue([{ ...DECISION, requestedByPrincipalId: ME }]);
    renderApprovals();
    expect(await screen.findByText(/不能批准自己发起的请求/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通过' })).toBeDisabled();
    expect(apiMock.approveDecision).not.toHaveBeenCalled();
  });

  it('renders empty states when there are no pending decisions', async () => {
    apiMock.listDecisions.mockResolvedValue([]);
    const { container } = renderApprovals();
    expect(await screen.findByText('没有待决审批')).toBeInTheDocument();
    expect(screen.getByText('选择一项审批请求')).toBeInTheDocument();
    await expectNoSeriousA11yIssues(container);
  });

  it('surfaces a rejected approval as an alert and supports reject action', async () => {
    apiMock.approveDecision.mockRejectedValueOnce(new Error('快照已过期，请刷新后重试'));
    renderApprovals();
    const approve = await screen.findByRole('button', { name: '通过' });
    await userEvent.click(approve);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('快照已过期，请刷新后重试'),
    );
    expect(screen.getByRole('button', { name: '通过' })).toBeEnabled();

    await userEvent.click(screen.getByRole('button', { name: '拒绝' }));
    await waitFor(() =>
      expect(apiMock.rejectDecision).toHaveBeenCalledWith(PROJECT.id, DECISION_ID, undefined),
    );
  });
});
