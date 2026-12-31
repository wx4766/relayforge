import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { IconSearch } from '../lib/icons';

export interface CommandItem {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  icon?: ReactNode;
  keywords?: string;
  onSelect: () => void;
}

export function CommandPalette({ items, onClose }: { items: CommandItem[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      `${item.title} ${item.subtitle ?? ''} ${item.group} ${item.keywords ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [items, query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActive((index) => Math.min(filtered.length - 1, index + 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
      } else if (event.key === 'Enter' && filtered[active]) {
        event.preventDefault();
        filtered[active].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, filtered, onClose]);

  const groups = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of filtered) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  let cursor = -1;

  return (
    <div
      className="overlay"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="palette-input-row">
          <IconSearch size={17} />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="跳转页面、缺陷或审批…"
          />
          <kbd>ESC</kbd>
        </div>
        <div className="palette-list">
          {groups.map(([group, groupItems]) => (
            <div key={group}>
              <div className="palette-group">{group}</div>
              {groupItems.map((item) => {
                cursor += 1;
                const isActive = cursor === active;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`palette-item ${isActive ? 'palette-item--active' : ''}`}
                    onMouseEnter={() => setActive(cursor)}
                    onClick={() => {
                      item.onSelect();
                      onClose();
                    }}
                  >
                    {item.icon && (
                      <span style={{ color: 'var(--text-tertiary)' }}>{item.icon}</span>
                    )}
                    <span className="u-grow u-truncate">{item.title}</span>
                    {item.subtitle && (
                      <span className="u-muted small u-truncate">{item.subtitle}</span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {filtered.length === 0 && <div className="empty">没有匹配的结果</div>}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>↵</kbd> 打开
          </span>
          <span>
            <kbd>ESC</kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  );
}
