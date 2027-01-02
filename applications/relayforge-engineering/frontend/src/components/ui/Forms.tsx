import {
  cloneElement,
  forwardRef,
  isValidElement,
  useId,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

export function Field({
  label,
  hint,
  required,
  children,
  wide = false,
}: {
  label?: string;
  hint?: string;
  required?: boolean;
  children: ReactNode;
  wide?: boolean;
}) {
  const generatedId = useId();
  const hintId = `${generatedId}-hint`;
  const childId =
    isValidElement(children) && typeof (children.props as { id?: unknown }).id === 'string'
      ? (children.props as { id: string }).id
      : generatedId;
  const control = label
    ? isValidElement(children)
      ? cloneElement(
          children as ReactElement<{
            id?: string;
            'aria-describedby'?: string;
            required?: boolean;
          }>,
          {
            id: childId,
            ...(hint ? { 'aria-describedby': hintId } : {}),
            ...(required && (children.props as { required?: boolean }).required === undefined
              ? { required: true }
              : {}),
          },
        )
      : children
    : children;
  return (
    <div className={['field', wide ? 'field--wide' : ''].filter(Boolean).join(' ')}>
      {label && (
        <label className="field-label" htmlFor={childId}>
          {label}
          {required && <span style={{ color: 'var(--danger)', marginLeft: 3 }}>*</span>}
        </label>
      )}
      {control}
      {hint && (
        <span className="field-hint" id={hintId}>
          {hint}
        </span>
      )}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input(props, ref) {
    return <input ref={ref} className="input" {...props} />;
  },
);

export function Select({
  children,
  className = '',
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={['select', className].filter(Boolean).join(' ')} {...rest}>
      {children}
    </select>
  );
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className="textarea" {...props} />;
}

export function Checkbox({
  label,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="checkbox-row">
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = '搜索…',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search-box" style={{ minWidth: 210 }}>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.35-4.35" />
      </svg>
      <input
        className="input"
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
    </div>
  );
}
