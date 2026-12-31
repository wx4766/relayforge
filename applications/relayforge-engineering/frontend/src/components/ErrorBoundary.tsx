import { Component, type ErrorInfo, type ReactNode } from 'react';
import { IconAlert } from '../lib/icons';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[RelayForge Console] render error', error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="login-shell">
          <div className="card card--pad" style={{ width: 'min(520px, 100%)' }}>
            <div className="u-row" style={{ marginBottom: 12, color: 'var(--danger)' }}>
              <IconAlert size={18} />
              <h2 style={{ fontSize: 'var(--text-lg)' }}>界面渲染遇到问题</h2>
            </div>
            <p className="u-secondary" style={{ fontSize: 'var(--text-sm)', marginBottom: 14 }}>
              页面发生未预期的错误，但服务端数据未受影响。可以重试渲染或刷新工作区。
            </p>
            <pre
              className="mono u-wrap"
              style={{
                padding: 12,
                borderRadius: 6,
                background: 'var(--surface-code)',
                color: 'var(--danger)',
                marginBottom: 16,
              }}
            >
              {this.state.error.message}
            </pre>
            <div className="u-row">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => this.setState({ error: null })}
              >
                重试渲染
              </button>
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
