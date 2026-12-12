import { useState, type ReactNode } from 'react';

type Context = { kind: 'session'; sessionId: string; title: string } | { kind: 'url'; url: string };
const sessionType = 'application/x-oria-session';

function readContext(data: DataTransfer): Context | null {
  const raw = data.getData(sessionType);
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw);
      if (
        value &&
        typeof value === 'object' &&
        'sessionId' in value &&
        'title' in value &&
        typeof value.sessionId === 'string' &&
        value.sessionId.trim() &&
        typeof value.title === 'string' &&
        value.title.trim()
      ) {
        return {
          kind: 'session',
          sessionId: value.sessionId.replace(/[\r\n[\]]/g, ' '),
          title: value.title.replace(/[\r\n[\]]/g, ' '),
        };
      }
    } catch {
      return null;
    }
    return null;
  }
  const candidate = (
    data
      .getData('text/uri-list')
      .split(/\r?\n/)
      .find((line) => line.trim() && !line.startsWith('#')) ?? data.getData('text/plain')
  ).trim();
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? { kind: 'url', url: url.href }
      : null;
  } catch {
    return null;
  }
}

export function ComposerDragContext({
  language,
  children,
}: {
  sessionKey: string;
  language: string;
  children: (context: { serialize: (text: string) => string; clear: () => void }) => ReactNode;
}) {
  const [items, setItems] = useState<Context[]>([]);
  const serialize = (text: string) =>
    items.length
      ? `${items.map((item) => (item.kind === 'session' ? `[引用历史会话: ${item.title} (id: ${item.sessionId})]` : `[参考链接: ${item.url}]`)).join('\n')}\n\n${text}`
      : text;
  return (
    <div
      onDragOver={(event) => {
        if (
          Array.from(event.dataTransfer.types).some((type) =>
            [sessionType, 'text/uri-list', 'text/plain'].includes(type)
          )
        )
          event.preventDefault();
      }}
      onDrop={(event) => {
        const item = readContext(event.dataTransfer);
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        setItems((current) => [...current, item]);
      }}
    >
      {items.length > 0 && (
        <div className="mx-auto flex max-w-[var(--thread-content-max-width)] flex-wrap gap-1 px-5 pb-1">
          {items.map((item, index) => {
            const label =
              item.kind === 'session'
                ? `${language === 'zh' ? '引用对话' : 'Conversation'}: ${item.title}`
                : (() => {
                    const url = new URL(item.url);
                    const path = url.pathname === '/' ? '' : url.pathname;
                    return `${url.hostname}${path.length > 36 ? `${path.slice(0, 35)}…` : path}`;
                  })();
            return (
              <span
                key={index}
                className="inline-flex max-w-full items-center gap-1 rounded-md bg-control px-2 py-1 text-xs text-text-400"
              >
                <span className="truncate">{label}</span>
                <button
                  type="button"
                  aria-label={`${language === 'zh' ? '移除' : 'Remove'} ${label}`}
                  onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}
      {children({ serialize, clear: () => setItems([]) })}
    </div>
  );
}
