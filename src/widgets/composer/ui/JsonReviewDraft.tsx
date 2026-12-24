import { useLayoutEffect, useRef, useState } from 'react';
import { planJsonReview, type JsonReviewReply } from '../../../../electron/shared/rpe-json-review';
import { clarificationHint } from '../../../../electron/shared/rpe-natural-intent';

type Props = {
  sessionId: string;
  input: string;
  zh: boolean;
  enabled: boolean;
  fill: (text: string) => void;
};
// The parent keys this component by the exact turn, workspace, profile and input.
export function JsonReviewDraft({ sessionId, input, zh, enabled, fill }: Props) {
  const [result, set] = useState<JsonReviewReply>();
  const current = useRef(false);
  const busy = useRef(false);
  const [pending, wait] = useState(false);
  const api = window.electronAPI?.oriaCore?.reviewJsonDraft;
  useLayoutEffect(() => {
    const plan = planJsonReview(input);
    if (
      !enabled ||
      !sessionId ||
      !api ||
      !plan ||
      (plan.kind === 'clarify' && plan.reason !== 'reference')
    )
      return;
    let live = true;
    current.current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await api({ sessionId, action: 'inspect', original: input });
        if (live) set(response);
      } catch {
        if (live) set({ kind: 'clarify', reason: 'unavailable' });
      }
    }, 350);
    return () => {
      live = false;
      current.current = false;
      clearTimeout(timer);
    };
  }, [api, enabled, sessionId, input]);
  if (result?.kind !== 'ready' || !enabled || !api) {
    if (result?.kind === 'clarify') {
      if (result.reason === 'unsupported')
        return zh
          ? '尚未发送。当前组件不支持受限 JSON 操作。'
          : 'Not sent. This component does not support scoped JSON.';
      if (result.reason === 'reference')
        return zh
          ? '尚未发送。请写明源文件名，无法确认上一轮的文件。'
          : 'Not sent. Name the source file. The previous file is unclear.';
      return zh
        ? '尚未发送。请重新核对项目、源文件和新文件名。'
        : 'Not sent. Recheck the project, source and new filename.';
    }
    return clarificationHint(input, zh);
  }
  const { draft, previous, ticket } = result;
  const apply = async () => {
    if (busy.current || !current.current) return;
    busy.current = true;
    wait(true);
    try {
      const response = await api({ sessionId, action: 'apply', ticket });
      if (!current.current) return;
      if (response.kind === 'applied') fill(response.text);
      else set({ kind: 'clarify', reason: 'changed' });
    } catch {
      if (current.current) set({ kind: 'clarify', reason: 'changed' });
    } finally {
      busy.current = false;
      if (current.current) wait(false);
    }
  };
  return (
    <>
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
      <button
        type="button"
        data-rpe-review-draft
        className="ml-2 underline"
        disabled={pending}
        onClick={() => void apply()}
      >
        {zh ? '填入草稿，不发送' : 'Fill draft without sending'}
      </button>
    </>
  );
}
