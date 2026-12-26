import { useCallback, useEffect, useState } from 'react';

interface HealthPayload {
  status: string;
  service: string;
  version: string;
  timestamp: string;
  requestId: string;
}

type ProbeState =
  | { kind: 'loading' }
  | { kind: 'ok'; payload: HealthPayload; latencyMs: number }
  | { kind: 'error'; message: string };

const HEALTH_URL = '/api/v1/health';

const PLANNED_MODULES = [
  { title: '项目工作台', detail: '组织、项目、团队与成员权限边界' },
  { title: 'Agent 接入', detail: 'Outbound Connector、心跳与凭证状态' },
  { title: '协作会话', detail: 'DIRECT / GROUP / 公告 / WorkItem Session' },
  { title: '缺陷协作', detail: '疑似问题、证据时间线、Patch 与验证' },
  { title: '人工审批', detail: '合并授权与高风险操作 Decision' },
  { title: '审计与可观测', detail: '关键操作追踪、投递与执行状态' },
];

export function App() {
  const [probe, setProbe] = useState<ProbeState>({ kind: 'loading' });

  const check = useCallback(async () => {
    const started = performance.now();
    try {
      const response = await fetch(HEALTH_URL, { headers: { accept: 'application/json' } });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as HealthPayload;
      setProbe({ kind: 'ok', payload, latencyMs: Math.round(performance.now() - started) });
    } catch (error) {
      setProbe({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), 10_000);
    return () => window.clearInterval(timer);
  }, [check]);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            RF
          </span>
          <div>
            <h1>RelayForge</h1>
            <p>Governed Human + Agent Collaboration Platform</p>
          </div>
        </div>
        <span className={`status-pill status-pill--${probe.kind}`}>
          {probe.kind === 'loading' && '正在探测后端…'}
          {probe.kind === 'ok' && `后端在线 · ${probe.latencyMs} ms`}
          {probe.kind === 'error' && '后端不可达'}
        </span>
      </header>

      <main className="content">
        <section className="hero">
          <p className="eyebrow">Phase 1 · ACK 协作内核</p>
          <h2>受治理的跨 Agent 协作工作区</h2>
          <p className="lede">
            连接运行在不同环境中的异构 Agent
            与人类成员：先定性、再修复，结论关联证据，关键决策由人掌握。
          </p>
        </section>

        <section className="grid">
          <article className="card">
            <h3>系统状态</h3>
            {probe.kind === 'ok' && (
              <dl className="facts">
                <div>
                  <dt>服务</dt>
                  <dd>{probe.payload.service}</dd>
                </div>
                <div>
                  <dt>版本</dt>
                  <dd>{probe.payload.version}</dd>
                </div>
                <div>
                  <dt>请求追踪 ID</dt>
                  <dd className="mono">{probe.payload.requestId}</dd>
                </div>
                <div>
                  <dt>探测时间</dt>
                  <dd>{new Date(probe.payload.timestamp).toLocaleString('zh-CN')}</dd>
                </div>
              </dl>
            )}
            {probe.kind === 'loading' && <p className="muted">正在请求 /api/v1/health…</p>}
            {probe.kind === 'error' && (
              <p className="error">
                无法连接后端（{probe.message}）。请确认后端已在 3000 端口启动。
              </p>
            )}
          </article>

          <article className="card">
            <h3>工作区蓝图</h3>
            <p className="muted">
              M1 身份与权限、M2 协作内核已通过 API 交付；控制台页面将沿真实协作主线逐步补齐。
            </p>
            <ul className="modules">
              {PLANNED_MODULES.map((item) => (
                <li key={item.title}>
                  <strong>{item.title}</strong>
                  <span>{item.detail}</span>
                </li>
              ))}
            </ul>
          </article>
        </section>
      </main>

      <footer className="footer">
        RelayForge · ACK Agent Collaboration Kernel · 所有权限在服务端校验
      </footer>
    </div>
  );
}
