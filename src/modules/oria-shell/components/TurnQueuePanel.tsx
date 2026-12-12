import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { ChevronDown, ChevronUp, GripVertical, Pencil, Play, Send, X } from 'lucide-react';
import { Reorder, useDragControls } from 'motion/react';
import { useState } from 'react';

import { useReducedMotion } from '@/shared/motion/useReducedMotion';

import type { OriaCoreTurnQueuePendingAction, OriaCoreTurnQueueSnapshotView } from '../model/types';

interface TurnQueuePanelProps {
  snapshot: OriaCoreTurnQueueSnapshotView | null;
  pendingAction: OriaCoreTurnQueuePendingAction | null;
  language: string;
  isTurnRunning: boolean;
  onEditQueuedTurn(queueItemId: string, text: string): Promise<boolean>;
  onMoveQueuedTurn(queueItemId: string, direction: 'up' | 'down'): Promise<boolean>;
  onReorderQueuedTurns(orderedIds: string[]): void;
  onRemoveQueuedTurn(queueItemId: string): Promise<boolean>;
  onSendQueuedTurnNow(queueItemId: string): Promise<boolean>;
  onResumeQueue(): Promise<boolean>;
}

interface EditingTurn {
  queueItemId: string;
  text: string;
}

interface RowContentProps {
  item: { queueItemId: string; text: string; status: string };
  isEditing: boolean;
  editing: EditingTurn | null;
  rowDisabled: boolean;
  labels: Record<string, string>;
  setEditing: (editing: EditingTurn | null) => void;
  submitEdit: () => void;
  onMoveQueuedTurn(queueItemId: string, direction: 'up' | 'down'): Promise<boolean>;
  onSendQueuedTurnNow(queueItemId: string): Promise<boolean>;
  onRemoveQueuedTurn(queueItemId: string): Promise<boolean>;
  queuedItemIds: string[];
  isTurnRunning: boolean;
}

function RenderRowContent({
  item,
  isEditing,
  editing,
  rowDisabled,
  labels,
  setEditing,
  submitEdit,
  onMoveQueuedTurn,
  onSendQueuedTurnNow,
  onRemoveQueuedTurn,
  queuedItemIds,
  isTurnRunning,
}: RowContentProps) {
  const queuedIndex = queuedItemIds.indexOf(item.queueItemId);
  return (
    <>
      {isEditing ? (
        <input
          autoFocus
          aria-label={labels.editText}
          value={editing!.text}
          disabled={rowDisabled}
          onChange={(event) => setEditing({ ...editing!, text: event.target.value })}
          onBlur={() => void submitEdit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void submitEdit();
            } else if (event.key === 'Escape') {
              setEditing(null);
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-border-subtle bg-transparent px-2 text-xs text-text-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{item.text}</span>
      )}
      <button
        type="button"
        aria-label={labels.edit}
        title={labels.edit}
        disabled={rowDisabled}
        onClick={() => setEditing({ queueItemId: item.queueItemId, text: item.text })}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
      >
        <Pencil size={12} />
      </button>
      <button
        type="button"
        aria-label={labels.moveUp}
        title={labels.moveUp}
        disabled={rowDisabled || queuedIndex === 0}
        onClick={() => void onMoveQueuedTurn(item.queueItemId, 'up')}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
      >
        <ChevronUp size={12} />
      </button>
      <button
        type="button"
        aria-label={labels.moveDown}
        title={labels.moveDown}
        disabled={rowDisabled || queuedIndex === queuedItemIds.length - 1}
        onClick={() => void onMoveQueuedTurn(item.queueItemId, 'down')}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
      >
        <ChevronDown size={12} />
      </button>
      <button
        type="button"
        aria-label={labels.sendNow}
        title={labels.sendNow}
        disabled={rowDisabled || isTurnRunning}
        onClick={() => void onSendQueuedTurnNow(item.queueItemId)}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
      >
        <Send size={12} />
      </button>
      <button
        type="button"
        aria-label={labels.remove}
        title={labels.remove}
        disabled={rowDisabled}
        onClick={async (event) => {
          const button = event.currentTarget;
          const composer = button
            .closest('[data-composer-shell]')
            ?.querySelector<HTMLTextAreaElement>('[data-composer-input]');
          if (await onRemoveQueuedTurn(item.queueItemId)) {
            if (document.activeElement === document.body || document.activeElement === button) {
              composer?.focus();
            }
          }
        }}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
      >
        <X size={12} />
      </button>
    </>
  );
}

function TurnQueueRow({
  canDrag,
  index,
  ...row
}: RowContentProps & { canDrag: boolean; index: number }) {
  const dragControls = useDragControls();
  const draggable = canDrag && !row.rowDisabled;
  return (
    <Reorder.Item
      as="div"
      value={row.item.queueItemId}
      role="listitem"
      data-oria-core-turn-queue-item={row.item.queueItemId}
      data-oria-core-turn-queue-item-status={row.item.status}
      dragListener={false}
      dragControls={dragControls}
      drag={draggable}
      layout
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      className="task-canvas-queue-row flex min-h-7 min-w-0 items-center gap-1 rounded-md px-2 text-text-400"
      style={{ cursor: draggable ? undefined : 'default' }}
    >
      {draggable ? (
        <button
          type="button"
          aria-label={row.labels.drag}
          title={row.labels.drag}
          className="inline-flex h-7 w-4 shrink-0 cursor-grab items-center justify-center text-text-500 hover:text-text-300 active:cursor-grabbing"
          onPointerDown={(event) => dragControls.start(event)}
        >
          <GripVertical size={12} />
        </button>
      ) : (
        <span className="w-4 shrink-0 text-[11px] tabular-nums text-text-500">{index + 1}</span>
      )}
      <RenderRowContent {...row} />
    </Reorder.Item>
  );
}

export function TurnQueuePanel({
  snapshot,
  pendingAction,
  language,
  isTurnRunning,
  onEditQueuedTurn,
  onMoveQueuedTurn,
  onReorderQueuedTurns,
  onRemoveQueuedTurn,
  onSendQueuedTurnNow,
  onResumeQueue,
}: TurnQueuePanelProps) {
  const [editing, setEditing] = useState<EditingTurn | null>(null);
  const prefersReducedMotion = useReducedMotion();
  if (!snapshot || (snapshot.items.length === 0 && snapshot.state === 'active')) return null;

  // 镜像自 Codex v26.818.41509 · composer.queuedMessage.*（zh: zh-CN-BQr_ouOR.js / en: queued-message-list chunk
  // defaultMessage）——C1-5：edit=编辑消息/Edit message、delete=删除排队的消息/Delete queued message、
  // interruptedQueue=由于你中断了当前响应，队列已暂停/Queue paused because you interrupted、
  // pausedTooltip=这条排队中的消息未能发送/This queued message could not be sent、
  // pausedTooltipRemedy=重试、编辑或删除该消息以继续发送排队的消息/Retry, edit, or delete it to continue the queue、
  // resumeInterruptedQueue=继续/Resume。
  // Oria 自有保留：region/title（Oria Core 排队消息/等待发送）、moveUp/moveDown（Codex 队列无排序）、
  // sendNow（Oria 立即发送=跳过队列即发，运行时禁用；Codex sendNow 为运行中提交=steer 语义，不同义不借用）、
  // editText/dispatching/updating。
  // 待开发（Hermes 队列域无对应，不假绑定）：retry/retryTooltip/retryTooltipRemedy（队列项无失败态，
  // 状态仅 queued/dispatching/consumed）、turnOn/turnOff（队列开关系能力位静态配置，无运行时开关）、
  // more（无溢出菜单）、openInSideChat（侧边聊天待开发）、imageAttachments/imagePreview/pastedTextAttachment/
  // additionalPastedTextAttachments（队列附件为文件路径，无图像/粘贴文本类别）。
  const labels =
    language === 'zh'
      ? {
          region: 'Oria Core 排队消息',
          title: '等待发送',
          edit: '编辑消息',
          editText: '编辑排队消息内容',
          moveUp: '上移排队消息',
          moveDown: '下移排队消息',
          drag: '拖拽排序排队消息',
          remove: '删除排队的消息',
          sendNow: '立即发送排队消息',
          resume: '继续',
          dispatching: '正在发送',
          updating: '正在更新队列…',
          stopped: '由于你中断了当前响应，队列已暂停',
          error: '这条排队中的消息未能发送',
          errorRemedy: '重试、编辑或删除该消息以继续发送排队的消息',
        }
      : {
          region: 'Oria Core queued turns',
          title: 'Queued turns',
          edit: 'Edit message',
          editText: 'Edit queued turn text',
          moveUp: 'Move queued turn up',
          moveDown: 'Move queued turn down',
          drag: 'Drag to reorder queued turn',
          remove: 'Delete queued message',
          sendNow: 'Send queued turn now',
          resume: 'Resume',
          dispatching: 'Dispatching',
          updating: 'Updating queue…',
          stopped: 'Queue paused because you interrupted',
          error: 'This queued message could not be sent',
          errorRemedy: 'Retry, edit, or delete it to continue the queue',
        };

  const pauseCopy =
    snapshot.state === 'paused-by-stop'
      ? labels.stopped
      : snapshot.state === 'paused-by-error'
        ? `${labels.error}${snapshot.pauseReason ? `${language === 'zh' ? '：' : ': '}${formatOriaCoreComposerError(snapshot.pauseReason, language)}` : ''}`
        : null;
  const dispatching = snapshot.items.some((item) => item.status === 'dispatching');
  const queuedItemIds = snapshot.items
    .filter((item) => item.status === 'queued')
    .map((item) => item.queueItemId);
  const nonQueuedItems = snapshot.items.filter((item) => item.status !== 'queued');
  const queuedItems = snapshot.items.filter((item) => item.status === 'queued');
  const canDrag = queuedItems.length > 1 && !prefersReducedMotion;

  const submitEdit = async () => {
    if (!editing) return;
    const item = snapshot.items.find((candidate) => candidate.queueItemId === editing.queueItemId);
    const text = editing.text.trim();
    if (!item || !text) return;
    if (text === item.text || (await onEditQueuedTurn(item.queueItemId, text))) {
      setEditing(null);
    }
  };

  return (
    <section
      role="region"
      aria-label={labels.region}
      data-oria-core-turn-queue-panel
      data-oria-core-turn-queue-state={snapshot.state}
      className="border-b border-border-subtle px-3 py-2 text-xs"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-text-300">
            {labels.title} · {snapshot.items.length}
          </p>
          {pauseCopy ? (
            <p className="mt-0.5 text-text-500 [overflow-wrap:anywhere]">{pauseCopy}</p>
          ) : null}
          {snapshot.state === 'paused-by-error' ? (
            <p className="mt-0.5 text-text-500">{labels.errorRemedy}</p>
          ) : null}
        </div>
        {snapshot.state !== 'active' ? (
          <button
            type="button"
            aria-label={labels.resume}
            disabled={pendingAction?.kind === 'resume'}
            onClick={() => void onResumeQueue()}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-control px-2 text-xs text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-40"
          >
            <Play size={12} />
            {labels.resume}
          </button>
        ) : null}
      </div>

      <p aria-live="polite" className="sr-only">
        {dispatching ? labels.dispatching : pendingAction ? labels.updating : ''}
      </p>

      <div role="list" aria-label={labels.title} className="mt-2 flex flex-col gap-1">
        {/* Non-queued items (dispatching, consumed) — not draggable */}
        {nonQueuedItems.map((item) => {
          const rowPending = pendingAction?.queueItemId === item.queueItemId;
          const rowDisabled = item.status === 'dispatching' || rowPending;
          const isEditing = editing?.queueItemId === item.queueItemId;
          const index = snapshot.items.indexOf(item);
          return (
            <div
              key={item.queueItemId}
              role="listitem"
              data-oria-core-turn-queue-item={item.queueItemId}
              data-oria-core-turn-queue-item-status={item.status}
              className="task-canvas-queue-row flex min-h-7 min-w-0 items-center gap-1 rounded-md px-2 text-text-400"
            >
              <span className="w-4 shrink-0 text-[11px] tabular-nums text-text-500">
                {index + 1}
              </span>
              <RenderRowContent
                item={item}
                isEditing={isEditing}
                editing={editing}
                rowDisabled={rowDisabled}
                labels={labels}
                setEditing={setEditing}
                submitEdit={submitEdit}
                onMoveQueuedTurn={onMoveQueuedTurn}
                onSendQueuedTurnNow={onSendQueuedTurnNow}
                onRemoveQueuedTurn={onRemoveQueuedTurn}
                queuedItemIds={queuedItemIds}
                isTurnRunning={isTurnRunning}
              />
            </div>
          );
        })}

        {/* Queued items — draggable via Framer Motion Reorder */}
        {queuedItems.length > 0 ? (
          <Reorder.Group
            as="div"
            axis="y"
            values={queuedItemIds}
            onReorder={onReorderQueuedTurns}
            className="flex flex-col gap-1"
            layoutScroll
          >
            {queuedItems.map((item) => (
              <TurnQueueRow
                key={item.queueItemId}
                item={item}
                index={snapshot.items.indexOf(item)}
                canDrag={canDrag}
                isEditing={editing?.queueItemId === item.queueItemId}
                editing={editing}
                rowDisabled={pendingAction?.queueItemId === item.queueItemId}
                labels={labels}
                setEditing={setEditing}
                submitEdit={submitEdit}
                onMoveQueuedTurn={onMoveQueuedTurn}
                onSendQueuedTurnNow={onSendQueuedTurnNow}
                onRemoveQueuedTurn={onRemoveQueuedTurn}
                queuedItemIds={queuedItemIds}
                isTurnRunning={isTurnRunning}
              />
            ))}
          </Reorder.Group>
        ) : null}
      </div>
    </section>
  );
}
