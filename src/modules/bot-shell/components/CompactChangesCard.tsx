import { resolveArtifactPath } from '../../../shared/lib/localArtifacts';
import { BotStageCanvasContext } from './BotStageCanvasContext';
import { useContext, useId, useState } from 'react';
import { ChevronRight, FileCode2, Files } from 'lucide-react';
import { useBotArtifactPreview } from './BotArtifactCards';
import type { BotFileChange, BotLanguage } from '../model/types';
import './bot-nextgen-cards.css';

export function CompactChangesCard({
  files,
  sessionId,
  workspace,
  language,
}: {
  files: BotFileChange[];
  sessionId?: string;
  workspace?: string | null;
  language: BotLanguage;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const openStageCanvas = useContext(BotStageCanvasContext);
  const viewer = useBotArtifactPreview(language, sessionId, openStageCanvas);
  if (!files.length) return null;
  const label =
    language === 'zh'
      ? `已更新 ${files.length} 个文件`
      : `Updated ${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  const root = workspace?.replaceAll('\\', '/').replace(/\/+$/, '') + '/';
  return (
    <section data-bot-changes-card className="bot-compact-changes" aria-label={label}>
      <button
        type="button"
        className="bot-compact-changes-summary"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <Files size={14} aria-hidden="true" />
        <strong>{label}</strong>
        <ChevronRight size={13} className="bot-compact-changes-chevron" aria-hidden="true" />
      </button>
      {expanded && (
        <ul id={id}>
          {files.map((file) => {
            const normalized = file.path.replaceAll('\\', '/');
            return (
              <li key={file.path}>
                <button
                  type="button"
                  onClick={() => viewer.preview(resolveArtifactPath(file.path, workspace))}
                  title={file.path}
                >
                  <FileCode2 size={13} aria-hidden="true" />
                  <span className="bot-compact-changes-path">
                    {workspace && normalized.startsWith(root)
                      ? normalized.slice(root.length)
                      : file.path}
                  </span>
                  {file.additions !== undefined && (
                    <span className="bot-compact-changes-plus">+{file.additions}</span>
                  )}
                  {file.deletions !== undefined && (
                    <span className="bot-compact-changes-minus">−{file.deletions}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {viewer.overlay}
    </section>
  );
}
