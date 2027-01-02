import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'default' | 'primary' | 'soft' | 'success' | 'danger' | 'ghost';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: boolean;
  block?: boolean;
}

export function Button({
  variant = 'default',
  size = 'md',
  icon = false,
  block = false,
  className = '',
  type = 'button',
  ...rest
}: ButtonProps) {
  const classes = [
    'btn',
    variant !== 'default' ? `btn--${variant}` : '',
    size !== 'md' ? `btn--${size}` : '',
    icon ? 'btn--icon' : '',
    block ? 'btn--block' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <button type={type} className={classes} {...rest} />;
}

export type BadgeTone =
  'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'violet' | 'cyan';

export function Badge({
  tone = 'neutral',
  dot = false,
  small = false,
  className = '',
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  small?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const classes = [
    'badge',
    tone !== 'neutral' ? `badge--${tone}` : '',
    dot ? 'badge--dot' : '',
    small ? 'badge--sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <span className={classes}>{children}</span>;
}

export function Card({
  pad = false,
  flush = false,
  className = '',
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { pad?: boolean; flush?: boolean }) {
  return (
    <div
      className={['card', pad ? 'card--pad' : '', flush ? 'card--flush' : '', className]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHead({
  title,
  subtitle,
  actions,
  icon,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="card-head">
      <div className="u-row" style={{ minWidth: 0 }}>
        {icon}
        <div>
          <h3>{title}</h3>
          {subtitle && <div className="u-muted">{subtitle}</div>}
        </div>
      </div>
      {actions && (
        <div className="u-row" style={{ flex: 'none' }}>
          {actions}
        </div>
      )}
    </div>
  );
}

export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="section-label" style={{ justifyContent: 'space-between' }}>
      <span>{children}</span>
      {action}
    </div>
  );
}

export function Avatar({
  name,
  kind = 'HUMAN',
  size = 'md',
}: {
  name: string;
  kind?: 'HUMAN' | 'AGENT';
  size?: 'sm' | 'md' | 'lg';
}) {
  const initials = (name || '?')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff ]/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <span
      className={[
        'avatar',
        kind === 'AGENT' ? 'avatar--agent' : '',
        size !== 'md' ? `avatar--${size}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      title={name}
      aria-hidden="true"
    >
      {initials || '?'}
    </span>
  );
}

export function StatusDot({
  tone = 'neutral',
  pulse = false,
}: {
  tone?: 'ok' | 'warn' | 'err' | 'neutral';
  pulse?: boolean;
}) {
  return (
    <span
      className={[
        'status-dot',
        tone !== 'neutral' ? `status-dot--${tone}` : '',
        pulse ? 'status-dot--pulse' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-state__icon">{icon}</div>}
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action && <div style={{ marginTop: 4 }}>{action}</div>}
    </div>
  );
}

export function Skeleton({
  height = 14,
  width = '100%',
}: {
  height?: number;
  width?: number | string;
}) {
  return <div className="skeleton" style={{ height, width }} aria-hidden="true" />;
}

export function LoadingBlock({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack" style={{ padding: 20 }} role="status" aria-label="加载中">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} height={index === 0 ? 22 : 14} width={index === 0 ? '42%' : '100%'} />
      ))}
    </div>
  );
}

export function KpiCard({
  label,
  value,
  foot,
  icon,
  tone = 'accent',
}: {
  label: string;
  value: ReactNode;
  foot?: ReactNode;
  icon?: ReactNode;
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'info';
}) {
  return (
    <Card className="kpi-card">
      <div className="kpi-top">
        <span className="kpi-label">{label}</span>
        {icon && (
          <span
            className="kpi-icon"
            style={{ color: `var(--${tone})`, background: `var(--${tone}-soft)` }}
          >
            {icon}
          </span>
        )}
      </div>
      <div className="kpi-value">{value}</div>
      {foot && <div className="kpi-foot">{foot}</div>}
    </Card>
  );
}

export function Meter({ value, tone = 'accent' }: { value: number; tone?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="meter">
      <div className="meter-fill" style={{ width: `${pct}%`, background: `var(--${tone})` }} />
    </div>
  );
}
