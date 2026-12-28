import { useLayoutEffect, useRef, useState } from 'react';
import { type JsonReviewReply } from '../../../../electron/shared/rpe-json-review';
import {
  clarificationHint,
  resolveJsonTurn,
  withdrawalRequest,
} from '../../../../electron/shared/rpe-natural-intent';

type Props = {
  sessionId: string;
  input: string;
  zh: boolean;
  identity: string;
  verified: (value: string | null) => void;
  enabled: boolean;
  fill: (text: string) => void;
};
// The parent keys this component by the exact turn, workspace, profile and input.
export function JsonReviewDraft({
  sessionId,
  input,
  zh,
  enabled,
  fill,
  identity,
  verified,
}: Props) {
  const [result, set] = useState<JsonReviewReply>();
  const current = useRef(false);
  const busy = useRef(false);
  const [pending, wait] = useState(false);
  const [revision, recheck] = useState(0);
  const { intent, plan } = resolveJsonTurn(input);
  const direct = intent?.kind === 'copy' || intent?.kind === 'read';
  const api = window.electronAPI?.oriaCore?.reviewJsonDraft;
  useLayoutEffect(() => {
    const { plan } = resolveJsonTurn(input);
    if (
      !enabled ||
      !sessionId ||
      !api ||
      !plan ||
      (plan.kind === 'clarify' && plan.reason !== 'reference')
    )
      return;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    current.current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await api({ sessionId, action: 'inspect', original: input });
        if (live) {
          set(response);
          if (response.kind === 'ready' || response.kind === 'reselect') {
            if (direct && response.kind === 'ready') verified(identity);
            expiry = setTimeout(() => {
              if (live) {
                verified(null);
                set({ kind: 'clarify', reason: 'changed' });
              }
            }, response.expiresInMs);
          }
        }
      } catch {
        if (live) set({ kind: 'clarify', reason: 'unavailable' });
      }
    }, 350);
    return () => {
      live = false;
      current.current = false;
      clearTimeout(timer);
      clearTimeout(expiry);
      verified(null);
    };
  }, [api, enabled, sessionId, input, revision, identity, direct, verified]);
  if (withdrawalRequest(input)) return <WithdrawalGuide sessionId={sessionId} zh={zh} />;
  if (!enabled)
    return zh
      ? '请等当前任务结束，移除附件并退出目标模式后单独核对。'
      : 'Review separately when idle, without attachments or goal mode.';
  if (!sessionId || !api)
    return zh ? '请在已打开的项目会话中核对文件。' : 'Open a project conversation to check files.';
  if (result?.kind !== 'ready' && result?.kind !== 'reselect') {
    if (result?.kind === 'clarify') {
      const messages = {
        disabled: ['请在连接器中启用 RPE 后重新核对。', 'Enable RPE in Connectors and recheck.'],
        unsupported: [
          '当前 RPE 不支持受限 JSON。请检查连接器中的版本管理。',
          'Check version management in the RPE connector for scoped JSON support.',
        ],
        workspace: ['请先打开项目会话。', 'Open a project conversation first.'],
        missing: [
          '项目根目录没有这个源文件。请核对文件名。',
          'Source missing from the project root. Check the filename.',
        ],
        exists: ['目标文件已经存在。请另选新文件名。', 'Destination exists. Choose a new name.'],
        'too-large': [
          '完整预览仅支持不超过 8192 字节的文件。',
          'A full preview is limited to 8192 bytes.',
        ],
        reference: [
          '无法确认上一轮的源文件。请直接写明文件名。',
          'Name the source file. The previous file is unclear.',
        ],
        changed: ['文件或会话已变化，请重新核对。', 'The file or session changed. Check again.'],
      };
      const message =
        result.reason in messages
          ? messages[result.reason as keyof typeof messages]
          : [
              '无法核对项目文件，请检查文件名、链接和组件状态。',
              'Check filenames, links and component availability.',
            ];
      return (
        <>
          {message[zh ? 0 : 1]}{' '}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => {
              set(undefined);
              recheck((n) => n + 1);
            }}
          >
            {zh ? '重新核对' : 'Check again'}
          </button>
        </>
      );
    }
    if (plan?.kind === 'draft' || (plan?.kind === 'clarify' && plan.reason === 'reference'))
      return zh ? '正在核对文件和组件…' : 'Checking files and component…';
    return clarificationHint(input, zh);
  }
  const { draft, previous, ticket } = result;
  const reselect = result.kind === 'reselect';
  const apply = async () => {
    if (busy.current || !current.current) return;
    busy.current = true;
    wait(true);
    try {
      const response = await api({ sessionId, action: 'apply', ticket });
      if (!current.current) return;
      if (response.kind === 'applied') {
        if (response.text === input) {
          set(undefined);
          recheck((n) => n + 1);
        } else fill(response.text);
      } else set({ kind: 'clarify', reason: 'changed' });
    } catch {
      if (current.current) set({ kind: 'clarify', reason: 'changed' });
    } finally {
      busy.current = false;
      if (current.current) wait(false);
    }
  };
  return (
    <>
      {reselect &&
        (zh
          ? '原选择已过期或文件已变化，请重新确认 · '
          : 'Selection expired or changed. Review again · ')}
      {previous && (zh ? '上一轮源文件 · ' : 'Previous source · ')}
      {draft.action === 'preview'
        ? zh
          ? '只读预览 · 发送后内容将提供给当前模型'
          : 'Read only · Sending shares contents with the current model'
        : draft.style === 'pretty'
          ? zh
            ? '格式化副本'
            : 'Format copy'
          : zh
            ? '压缩副本'
            : 'Minify copy'}
      {' · '}
      <bdi>{draft.source}</bdi>
      {draft.action === 'copy' && (
        <>
          {' '}
          → <bdi>{draft.target}</bdi>
          {zh ? ' · 需审批，保留原件' : ' · Approval required, keep original'}
        </>
      )}
      {(!direct || reselect) && (
        <button
          type="button"
          data-rpe-review-draft
          className="ml-2 underline"
          disabled={pending}
          onClick={() => void apply()}
        >
          {reselect
            ? zh
              ? '重新选择，不发送'
              : 'Select again without sending'
            : zh
              ? '填入草稿，不发送'
              : 'Fill draft without sending'}
        </button>
      )}
    </>
  );
}

// Navigate to an existing review. Only the card may confirm a withdrawal.
function WithdrawalGuide({ sessionId, zh }: { sessionId: string; zh: boolean }) {
  const [missing, setMissing] = useState(false);
  function open() {
    const panel = Array.from(
      document.querySelectorAll<HTMLElement>('[data-rpe-review-session]')
    ).find((el) => el.dataset.rpeReviewSession === sessionId);
    const cards = panel?.querySelectorAll<HTMLElement>('[data-rpe-withdrawable]');
    if (!cards?.length || !panel) {
      setMissing(true);
      return;
    }
    const target = cards.length === 1 ? cards[0] : panel;
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
    setMissing(false);
  }
  return (
    <>
      {missing
        ? zh
          ? '本会话没有可撤回的待审或待运行提案。请核对执行回执。'
          : 'No pending proposals here. Check the execution receipts.'
        : zh
          ? '尚未撤回。请在本会话选择提案并确认撤回。'
          : 'Nothing withdrawn. Choose a proposal in this conversation and confirm.'}
      <button type="button" className="ml-2 underline" onClick={open}>
        {zh ? '查看提案' : 'View proposals'}
      </button>
    </>
  );
}
