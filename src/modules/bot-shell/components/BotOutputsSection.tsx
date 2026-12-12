import { Copy, FolderOpen } from 'lucide-react';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import { useContext, useId, useMemo, useState } from 'react';
import { useBotArtifactPreview } from './BotArtifactCards';
import { BotStageCanvasContext } from './BotStageCanvasContext';
import { localizePathAccessError } from '../../../shared/ui/ArtifactQuickLook';
import { copyText } from '../../../shared/utils/helpers';
import type { BotShellController } from '../hooks/useBotShell';
import { collectBotOutputPaths } from '../model/botOutputPaths';
import type { BotLanguage } from '../model/types';
import { BotDrawerDisclosure } from './BotDrawerDisclosure';
import './bot-outputs.css';

function OutputRow({
  path,
  sessionId,
  language,
}: {
  path: string;
  sessionId: string | null;
  language: BotLanguage;
}) {
  const zh = language === 'zh';
  const name = path.split(/[\\/]/).at(-1);
  const reveal = typeof window === 'undefined' ? undefined : window.electronAPI?.showItemInFolder;
  // The desktop reveal action requires an absolute path and a session for scoped access.
  const canReveal = !!reveal && !!sessionId && /^(?:\/(?!\/)|[a-z]:[\\/])/i.test(path);
  const label = canReveal
    ? zh
      ? '在文件夹中显示'
      : 'Show in folder'
    : zh
      ? '复制路径'
      : 'Copy path';
  const openStageCanvas = useContext(BotStageCanvasContext);
  const viewer = useBotArtifactPreview(language, sessionId ?? undefined, openStageCanvas);
  const ActionIcon = canReveal ? FolderOpen : Copy;
  const [feedback, setFeedback] = useState('');
  async function activate() {
    setFeedback('');
    if (!canReveal) {
      const copied = await copyText(path);
      setFeedback(
        copied ? (zh ? '已复制路径' : 'Path copied') : zh ? '无法复制路径' : 'Could not copy path'
      );
      return;
    }
    try {
      const result = await reveal(path, sessionId);
      if (!result?.ok)
        setFeedback(localizePathAccessError(language, result ?? { ok: false }, 'reveal'));
    } catch {
      setFeedback(localizePathAccessError(language, { ok: false }, 'reveal'));
    }
  }
  return (
    <li>
      <div className="bot-output-entry">
        <button
          type="button"
          className="bot-output-row"
          title={path}
          aria-label={name}
          onClick={() => viewer.preview(path)}
        >
          <FileTypeIcon path={path} size={14} />
          <span>{name}</span>
        </button>
        <button
          type="button"
          className="bot-output-action"
          title={label}
          aria-label={`${label}: ${name}`}
          onClick={() => void activate()}
        >
          <ActionIcon size={13} aria-hidden="true" />
        </button>
      </div>
      {viewer.overlay}
      {feedback && (
        <p role="status" className="bot-info-detail">
          {feedback}
        </p>
      )}
    </li>
  );
}

const VISIBLE_OUTPUTS = 3;

export function BotOutputsSection({
  controller,
  language,
}: {
  controller: BotShellController;
  language: BotLanguage;
}) {
  const { thread, workspace, activeSessionId } = controller;
  const messages = thread?.messages;
  const paths = useMemo(
    () => collectBotOutputPaths(messages ?? [], workspace),
    [messages, workspace]
  );
  const zh = language === 'zh';
  const title = zh ? '输出内容' : 'Outputs';
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  if (!paths.length) return null;
  return (
    <section className="bot-info-section bot-outputs" data-bot-outputs-section aria-label={title}>
      <h3 className="bot-info-section-title">{title}</h3>
      <ul id={listId} className="bot-output-list">
        {(expanded ? paths : paths.slice(0, VISIBLE_OUTPUTS)).map((path) => (
          <OutputRow key={path} path={path} sessionId={activeSessionId} language={language} />
        ))}
      </ul>
      {paths.length > VISIBLE_OUTPUTS && (
        <BotDrawerDisclosure
          expanded={expanded}
          controls={listId}
          language={language}
          moreLabel={`${zh ? '显示更多' : 'Show more'} (${paths.length - VISIBLE_OUTPUTS})`}
          onToggle={() => setExpanded(!expanded)}
        />
      )}
    </section>
  );
}
