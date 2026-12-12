import { ChevronDown, ChevronUp, Settings, X } from 'lucide-react';
import { useChatStore } from '../../../stores/useChatStore';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';

export interface ComposerQueuedTurn {
  id: string;
  content: string;
  attachmentPaths: string[];
  kernelId?: string;
}

interface StatusNoticeProps {
  agentStatus: 'configured' | 'preview' | 'error';
  agentStatusReason?: string;
  turnControlNotice: string;
  queuedTurns?: ComposerQueuedTurn[];
  language: string;
  onOpenSettings: () => void;
  onRemoveQueuedTurn?: (id: string) => void | boolean | Promise<void | boolean>;
  onMoveQueuedTurn?: (
    id: string,
    direction: 'up' | 'down'
  ) => void | boolean | Promise<void | boolean>;
  onFocusComposer?: () => void;
}

export function StatusNotice({
  agentStatus,
  agentStatusReason,
  turnControlNotice,
  queuedTurns = [],
  language,
  onOpenSettings,
  onRemoveQueuedTurn,
  onMoveQueuedTurn,
  onFocusComposer,
}: StatusNoticeProps) {
  const shouldShow =
    agentStatus === 'error' || Boolean(turnControlNotice) || queuedTurns.length > 0;
  if (!shouldShow) return null;
  const statusKind = agentStatus === 'error' ? 'error' : turnControlNotice ? 'notice' : 'queued';

  const labels =
    language === 'zh'
      ? {
          modelNotReady: '模型未就绪',
          configure: '设置',
          agentQueuedTitle: '等待发送',
          agentQueuedMoveUp: '上移排队消息',
          agentQueuedMoveDown: '下移排队消息',
          agentQueuedRemove: '从队列移除',
        }
      : {
          modelNotReady: 'Model is not ready',
          configure: 'Settings',
          agentQueuedTitle: 'Queued turns',
          agentQueuedMoveUp: 'Move queued turn up',
          agentQueuedMoveDown: 'Move queued turn down',
          agentQueuedRemove: 'Remove from queue',
        };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-task-canvas-status={statusKind}
      className="task-canvas-composer-status border-b border-border-subtle px-3 py-2 text-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 leading-5 text-text-400">
          {statusKind === 'error' ? (
            <>
              <span className="font-medium text-danger">{labels.modelNotReady}</span>
              {agentStatusReason && (
                <span className="ml-2">
                  {formatOriaCoreComposerError(agentStatusReason, language)}
                </span>
              )}
            </>
          ) : statusKind === 'notice' ? (
            <span className="font-medium text-text-300">{turnControlNotice}</span>
          ) : (
            <span className="font-medium text-text-300">
              {labels.agentQueuedTitle} · {queuedTurns.length}
            </span>
          )}
        </div>
        {statusKind === 'error' && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-control px-2 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
          >
            <Settings size={14} />
            {labels.configure}
          </button>
        )}
      </div>
      {queuedTurns.length > 0 && (
        <div role="list" aria-label={labels.agentQueuedTitle} className="mt-2 flex flex-col gap-1">
          {queuedTurns.map((turn, index) => (
            <div
              key={turn.id}
              role="listitem"
              className="task-canvas-queue-row flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-text-400"
            >
              <span className="shrink-0 text-[11px] tabular-nums text-text-500">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate">{turn.content}</span>
              <button
                type="button"
                onClick={() => {
                  if (onMoveQueuedTurn) void onMoveQueuedTurn(turn.id, 'up');
                  else moveQueuedTurn(turn.id, 'up');
                }}
                disabled={index === 0}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-40"
                aria-label={labels.agentQueuedMoveUp}
                title={labels.agentQueuedMoveUp}
              >
                <ChevronUp size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onMoveQueuedTurn) void onMoveQueuedTurn(turn.id, 'down');
                  else moveQueuedTurn(turn.id, 'down');
                }}
                disabled={index === queuedTurns.length - 1}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-40"
                aria-label={labels.agentQueuedMoveDown}
                title={labels.agentQueuedMoveDown}
              >
                <ChevronDown size={12} />
              </button>
              {onRemoveQueuedTurn ? (
                <button
                  type="button"
                  onClick={() => {
                    void onRemoveQueuedTurn(turn.id);
                    onFocusComposer?.();
                  }}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                  aria-label={labels.agentQueuedRemove}
                  title={labels.agentQueuedRemove}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  function moveQueuedTurn(turnId: string, direction: 'up' | 'down') {
    const store = useChatStore.getState();
    const sessionId = Object.entries(store.visibleQueuedTurnsBySessionId).find(([, turns]) =>
      turns.some((turn) => turn.id === turnId)
    )?.[0];
    if (sessionId) store.moveVisibleQueuedTurn(sessionId, turnId, direction);
  }
}
