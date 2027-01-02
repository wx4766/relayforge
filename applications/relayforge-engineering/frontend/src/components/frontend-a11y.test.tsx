// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import { Notice } from './Notice';
import { Button, EmptyState, LoadingBlock } from './ui/Primitives';
import { Field, Input } from './ui/Forms';
import { LoginPage } from '../pages/LoginPage';

const apiLogin = vi.fn();
vi.mock('../lib/api', () => ({
  api: { login: (...args: unknown[]) => apiLogin(...args) },
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : '请求失败'),
}));

async function expectNoSeriousA11yIssues(container: HTMLElement) {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  const serious = results.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  );
  expect(
    serious.map((violation) => `${violation.id}: ${violation.nodes.map((n) => n.html).join(', ')}`),
  ).toEqual([]);
}

describe('H2 — console a11y, error and empty states', () => {
  afterEach(() => {
    cleanup();
    apiLogin.mockReset();
  });

  it('associates Field labels and hints with their controls and passes axe', async () => {
    const { container } = render(
      <Field label="邮箱" hint="用于登录" required>
        <Input type="email" />
      </Field>,
    );
    const input = screen.getByLabelText(/邮箱/);
    expect(input).toBeRequired();
    expect(input).toHaveAccessibleDescription('用于登录');
    await expectNoSeriousA11yIssues(container);
  });

  it('exposes Notice alert/status semantics and a labeled dismiss action', async () => {
    const onDismiss = vi.fn();
    const { container, rerender } = render(
      <Notice tone="error" message="服务器拒绝请求" onDismiss={onDismiss} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('服务器拒绝请求');
    await userEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await expectNoSeriousA11yIssues(container);

    rerender(<Notice tone="info" message="审批已通过" />);
    expect(screen.getByRole('status')).toHaveTextContent('审批已通过');
    await expectNoSeriousA11yIssues(container);
  });

  it('renders empty and loading states with predictable semantics', async () => {
    const { container, rerender } = render(<LoadingBlock rows={3} />);
    expect(container.querySelector('[aria-label="加载中"]')).toBeInTheDocument();
    await expectNoSeriousA11yIssues(container);

    rerender(
      <EmptyState
        title="没有待决审批"
        description="当前筛选下没有决策请求。"
        action={<Button variant="primary">刷新</Button>}
      />,
    );
    expect(screen.getByRole('heading', { name: '没有待决审批' })).toBeInTheDocument();
    expect(screen.getByText('当前筛选下没有决策请求。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新' })).toHaveAttribute('type', 'button');
    await expectNoSeriousA11yIssues(container);
  });

  it('recovers from a render error via the ErrorBoundary retry action', async () => {
    let shouldThrow = true;
    function Boom() {
      if (shouldThrow) throw new Error('模拟渲染故障');
      return <p>工作区已恢复</p>;
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container } = render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );
      expect(screen.getByText('界面渲染遇到问题')).toBeInTheDocument();
      expect(screen.getByText('模拟渲染故障')).toBeInTheDocument();
      await expectNoSeriousA11yIssues(container);

      shouldThrow = false;
      await userEvent.click(screen.getByRole('button', { name: '重试渲染' }));
      expect(screen.getByText('工作区已恢复')).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('submits the LoginPage form with accessible labels and shows error state', async () => {
    apiLogin.mockRejectedValueOnce(new Error('凭据无效')).mockResolvedValueOnce(undefined);
    const { container } = render(<LoginPage />);
    const email = screen.getByLabelText(/邮箱/);
    const password = screen.getByLabelText(/密码/);
    expect(email).toBeRequired();
    expect(password).toBeRequired();
    await expectNoSeriousA11yIssues(container);

    await userEvent.type(email, 'admin@relayforge.local');
    await userEvent.type(password, 'secret');
    await userEvent.click(screen.getByRole('button', { name: /登录/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('凭据无效'));
    expect(apiLogin).toHaveBeenCalledWith('admin@relayforge.local', 'secret');

    await userEvent.click(screen.getByRole('button', { name: /登录/ }));
    await waitFor(() => expect(apiLogin).toHaveBeenCalledTimes(2));
  });
});
