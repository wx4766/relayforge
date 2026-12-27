import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { Notice } from '../components/Notice';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError('请输入邮箱与密码');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.login(email.trim(), password);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="login-card">
        <div className="brand brand--login">
          <span className="brand-mark" aria-hidden="true">
            RF
          </span>
          <div>
            <h1>RelayForge</h1>
            <p>受治理的人机协作平台 · 控制台</p>
          </div>
        </div>
        <h2>登录工作区</h2>
        <p className="muted">
          使用组织账号登录。首次运行演示请先执行 <code>pnpm demo:seed</code>，演示账号见 README。
        </p>
        {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}
        <form className="form" onSubmit={(event) => void submit(event)}>
          <label className="field">
            <span>邮箱</span>
            <input
              className="input"
              type="email"
              autoComplete="username"
              placeholder="demo@relayforge.local"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>密码</span>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
          </label>
          <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </button>
        </form>
        <p className="login-foot">所有权限在服务端校验 · 关键决策由人类掌握</p>
      </div>
    </div>
  );
}
