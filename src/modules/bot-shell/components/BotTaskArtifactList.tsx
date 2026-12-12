import { useState, useRef } from 'react';
import { FileText, ShieldAlert } from 'lucide-react';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { BotLanguage } from '../model/types';
import { classifyTaskArtifactAccess, taskArtifactAccessReason } from '../model/taskArtifactAccess';
import { useBotArtifactPreview } from './BotArtifactCards';
import { BotProjectWebPreview } from './BotProjectWebPreview';

/** Local project pages only — same rule as the workbench HTML promote path. */
function isLocalHtmlArtifact(path: string) {
  return /\.html?$/i.test(path);
}

/**
 * Delivery artifacts in the task inbox. Nothing is read until the user clicks,
 * and the read is bound to the task's own original session — never the
 * currently open conversation.
 */
export function BotTaskArtifactList({
  task,
  language,
  onReturnToSession,
  onScreenshotCopied,
  onClosePreviewToChat,
}: {
  task: BotTaskRecord;
  language: BotLanguage;
  /** Returns to the task's original Bot conversation (never some other one). */
  onReturnToSession?: () => void;
  onScreenshotCopied?: () => void;
  onClosePreviewToChat?: () => void;
}) {
  const zh = language === 'zh';
  const artifacts = task.delivery?.artifacts ?? [];
  const viewer = useBotArtifactPreview(language, task.sessionId);
  const [expanded, setExpanded] = useState(false);
  const intent = useRef(0);
  const [unavailable, setUnavailable] = useState(false);
  const [movedPath, setMovedPath] = useState<string | null>(null);
  const owner = { sessionId: task.sessionId, cwd: task.cwd, backend: task.backend };
  const context = { sessionId: task.sessionId, workspace: task.cwd ?? null };
  const visible = expanded ? artifacts : artifacts.slice(0, 3);

  const open = async (path: string) => {
    const ticket = ++intent.current;
    setMovedPath(null);
    try {
      const resolved = await window.electronAPI?.oriaCore?.resolvePreviewTarget?.({
        sessionId: task.sessionId ?? '',
        target: path,
      });
      if (ticket !== intent.current) return;
      if (resolved?.kind !== 'file') throw new Error('Unavailable');
      viewer.preview(path);
    } catch (error) {
      if (ticket !== intent.current) return;
      setUnavailable(!/missing|moved|not found|ENOENT|不存在|移动/i.test(String(error)));
      setMovedPath(path);
    }
  };

  if (!artifacts.length) return null;
  return (
    <>
      <ul className="bot-task-artifacts" aria-label={zh ? '产物' : 'Artifacts'}>
        {visible.map((artifact) => {
          const access = classifyTaskArtifactAccess(owner, artifact, context);
          const name = artifact.replaceAll('\\', '/').split('/').at(-1) || artifact;
          if (access.state === 'blocked') {
            return (
              <li
                key={artifact}
                className="bot-task-artifact-blocked"
                data-artifact-state="blocked"
                data-artifact-issue={access.issue}
              >
                <ShieldAlert size={14} aria-hidden="true" strokeWidth={1.75} />
                <div>
                  <span className="bot-task-badge">{zh ? '不可打开' : 'Not openable'}</span>
                  <code data-sensitive>{artifact}</code>
                  <p className="bot-task-warning" role="note">
                    {taskArtifactAccessReason(access.issue, language)}
                  </p>
                </div>
              </li>
            );
          }
          return (
            <li
              key={artifact}
              data-artifact-state="ready"
              data-artifact-moved={movedPath === access.path || undefined}
            >
              <BotProjectWebPreview
                language={language}
                sessionId={task.sessionId ?? ''}
                path={access.path}
                html={isLocalHtmlArtifact(access.path)}
                onScreenshotCopied={onScreenshotCopied}
                onClosePreviewToChat={onClosePreviewToChat}
                onFilePreview={() => void open(access.path)}
              >
                <button
                  type="button"
                  className="bot-task-artifact-open"
                  title={zh ? '预览此文件' : 'Preview this file'}
                  onClick={() => void open(access.path)}
                >
                  <FileText size={14} aria-hidden="true" strokeWidth={1.75} />
                  {isLocalHtmlArtifact(access.path) && (zh ? '文件预览 · ' : 'File preview · ')}
                  {name}
                </button>
              </BotProjectWebPreview>
              <code className="bot-task-artifact-path" data-sensitive>
                {artifact}
              </code>
              {movedPath === access.path && (
                <p className="bot-task-warning" role="alert">
                  {unavailable
                    ? zh
                      ? '无法核对访问权限，请回到原会话重新选择文件。'
                      : 'Access could not be verified. Select the file again in the original conversation.'
                    : zh
                      ? '文件不存在或已被移动。请回到原会话重新选择。'
                      : 'File is missing or was moved. Locate it in the original conversation.'}
                  {onReturnToSession && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="bot-task-artifact-open"
                        onClick={onReturnToSession}
                      >
                        {zh ? '回到原会话重新定位' : 'Return to the original conversation'}
                      </button>
                    </>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {artifacts.length > 3 && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded
            ? zh
              ? '收起产物'
              : 'Show fewer'
            : zh
              ? `展开全部 ${artifacts.length} 项产物`
              : `Show all ${artifacts.length} artifacts`}
        </button>
      )}
      {viewer.overlay}
    </>
  );
}
