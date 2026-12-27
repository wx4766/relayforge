interface NoticeProps {
  tone: 'error' | 'info';
  message: string;
  onDismiss?: () => void;
}

export function Notice({ tone, message, onDismiss }: NoticeProps) {
  return (
    <div className={`notice notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="notice-close" onClick={onDismiss} aria-label="关闭提示">
          ×
        </button>
      )}
    </div>
  );
}
