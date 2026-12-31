import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { IconArrowRight, IconShield } from '../lib/icons';
import { Button } from '../components/ui/Primitives';
import { Field, Input } from '../components/ui/Forms';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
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
        <div className="login-brand">
          <span className="brand-mark" style={{ width: 38, height: 38, fontSize: 14 }}>
            RF
          </span>
          <div>
            <h1>RelayForge</h1>
            <p>Governed Human + Agent Collaboration</p>
          </div>
        </div>
        <h2>登录工作区</h2>
        <p>所有权限与审计均由服务端强制执行。</p>

        {error && (
          <div className="notice notice--error" role="alert" style={{ marginBottom: 16 }}>
            <span>{error}</span>
          </div>
        )}

        <form className="form" onSubmit={(event) => void submit(event)}>
          <Field label="邮箱" required>
            <Input
              type="email"
              autoComplete="username"
              autoFocus
              placeholder="demo@relayforge.local"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </Field>
          <Field label="密码" required>
            <Input
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" block disabled={busy}>
            {busy ? (
              <span className="spinner" />
            ) : (
              <>
                登录 <IconArrowRight size={15} />
              </>
            )}
          </Button>
        </form>

        <div className="login-foot">
          <span className="u-row" style={{ gap: 5 }}>
            <IconShield size={12} /> RBAC · ACL · Audit
          </span>
          <span className="mono">ACK Foundation</span>
        </div>
      </div>
    </div>
  );
}
