import { useLayoutEffect, useRef } from 'react';
import type { MissionControlState, MissionItem } from '../hooks/useMissionControlState';
import './mission-control.css';

export function MissionKanbanDrawer({
  state,
  language,
  open,
  focus,
}: {
  state: MissionControlState;
  language: 'zh' | 'en';
  open: boolean;
  focus?: { id: string };
}) {
  const selected = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!open || !focus) return;
    selected.current?.focus({ preventScroll: true });
    selected.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, focus]);
  if (!open || !state.isVisible) return null;
  const zh = language === 'zh';
  const columns: Array<[string, MissionItem[]]> = [
    [zh ? '进行中' : 'In Progress', state.inProgress],
    [zh ? '待你审批' : 'Needs Review', state.needsReview],
    [zh ? '已交付' : 'Delivered', state.delivered],
  ];
  return (
    <section
      id="mission-drawer"
      className="mission-drawer"
      aria-label={zh ? '任务控制台' : 'Mission control'}
    >
      {columns.map(([title, items]) => (
        <div className="mission-column" key={title}>
          <h3>
            {title} <span>{items.length}</span>
          </h3>
          {items.map((item) => (
            <article
              className="mission-card"
              key={item.id}
              ref={focus?.id === item.id ? selected : undefined}
              tabIndex={focus?.id === item.id ? -1 : undefined}
            >
              <strong>{item.title}</strong>
              {item.summary && (
                <p
                  title={item.summary}
                  style={
                    focus?.id === item.id
                      ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
                      : undefined
                  }
                >
                  {item.summary}
                </p>
              )}
              {item.detail && <small>{item.detail}</small>}
              {!item.detail && item.kind === 'agent' && item.timestamp ? (
                <small>
                  {Math.max(0, Math.floor((Date.now() - item.timestamp) / 60000))}{' '}
                  {zh ? '分钟前' : 'min ago'}
                </small>
              ) : null}
              <div className="mission-actions">
                {item.approve && (
                  <button onClick={() => state.onApproveItem(item)}>
                    {zh ? '一键批准' : 'Approve'}
                  </button>
                )}
                {item.reject && (
                  <button onClick={() => state.onRejectItem(item)}>{zh ? '拒绝' : 'Reject'}</button>
                )}
                {item.inspect && item.kind !== 'kanban' && (
                  <button onClick={() => state.onInspectItem(item)}>
                    {zh ? '检视' : 'Inspect'}
                  </button>
                )}
                {item.openArtifact && (
                  <button onClick={() => state.onOpenArtifact(item)}>
                    {zh ? '打开产物' : 'Open artifact'}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      ))}
    </section>
  );
}
