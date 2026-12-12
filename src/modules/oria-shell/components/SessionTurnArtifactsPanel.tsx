import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import type { TurnOutcomeIndex } from '../../../entities/run';
import {
  buildSessionToolWrittenFiles,
  type SessionToolWrittenFile,
} from '../model/sessionToolWrittenFiles';
import { shouldOpenQuickLook } from '../../chat-shell';

interface SessionTurnArtifactsPanelProps {
  language: 'zh' | 'en';
  turnOutcomeIndex: TurnOutcomeIndex | null | undefined;
  onOpenFile: (path: string) => void;
  onOpenQuickLook?: (path: string) => void;
}

const copy = {
  zh: {
    title: '本会话产物',
    empty: '本会话尚无模型写入的文件。',
    hint: '仅显示写入类工具实际写出的文件（不含只读路过）。',
  },
  en: {
    title: 'Session outputs',
    empty: 'No model-written files in this session yet.',
    hint: 'Only files written by write-like tools (reads are omitted).',
  },
} as const;

/**
 * Right-rail list of files the model wrote this session, grouped by turn.
 * Data source: TurnOutcomeIndex outputs only — no change-tracker / watcher.
 */
export function SessionTurnArtifactsPanel({
  language,
  turnOutcomeIndex,
  onOpenFile,
  onOpenQuickLook,
}: SessionTurnArtifactsPanelProps) {
  const t = copy[language];
  const turns = buildSessionToolWrittenFiles(turnOutcomeIndex, language);

  return (
    <div data-session-turn-artifacts className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-border-subtle px-4 py-3">
        <div className="text-sm font-medium text-text-100">{t.title}</div>
        <div className="mt-1 text-[11px] leading-4 text-text-500">{t.hint}</div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
        {turns.length === 0 ? (
          <div
            data-session-turn-artifacts-empty
            className="flex h-40 items-center justify-center px-4 text-center text-xs text-text-500"
          >
            {t.empty}
          </div>
        ) : (
          <div className="space-y-4">
            {[...turns].reverse().map((turn) => (
              <section
                key={turn.turnId}
                data-session-turn-group={turn.turnId}
                className="rounded-xl border border-border-subtle bg-[hsl(var(--z6)/0.02)]"
              >
                <header className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
                  <span className="text-xs font-medium text-text-200">{turn.turnLabel}</span>
                  <span className="text-[10px] text-text-500">{turn.files.length}</span>
                </header>
                <ul className="divide-y divide-border-subtle">
                  {turn.files.map((file) => (
                    <TurnFileRow
                      key={file.path}
                      file={file}
                      onOpenFile={onOpenFile}
                      onOpenQuickLook={onOpenQuickLook}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TurnFileRow({
  file,
  onOpenFile,
  onOpenQuickLook,
}: {
  file: SessionToolWrittenFile;
  onOpenFile: (path: string) => void;
  onOpenQuickLook?: (path: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        data-session-turn-file={file.path}
        data-session-turn-file-kind={file.kind}
        onClick={(event) => {
          if (event.detail > 1) return;
          if (onOpenQuickLook && shouldOpenQuickLook(file.path)) {
            onOpenQuickLook(file.path);
          } else {
            onOpenFile(file.path);
          }
        }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-control-hover"
      >
        <FileTypeIcon path={file.path} size={16} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-text-100">{file.title}</span>
          <span className="block truncate font-mono text-[10px] text-text-500">{file.path}</span>
        </span>
      </button>
    </li>
  );
}
