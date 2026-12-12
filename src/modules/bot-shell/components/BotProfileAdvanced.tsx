import { useId, useState, useRef, useEffect } from 'react';
import type { BotProfileEditor } from '../hooks/useBotProfileSettings';
import type { BotExecutionEngine } from '../model/botBackendConfig';
import { BotRuntimeSummary } from './BotRuntimeSummary';

export function BotProfileAdvanced({
  editor,
  cliSession,
  editable,
  zh,
  profile,
}: {
  editor: BotProfileEditor;
  cliSession: boolean;
  editable: boolean;
  zh: boolean;
  profile: string | null;
}) {
  const { backend, originalBackend, busy, engineLocked, engineLockedHint, changeBackend } = editor;
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [pickError, setPickError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latest = useRef(editor);
  latest.current = editor;
  const pickDirectory = async () => {
    const engine = backend.engine;
    try {
      setPickError('');
      const result = await window.electronAPI?.modelSettings?.pickDefaultProjectDir?.();
      if (
        alive.current &&
        latest.current.backend.engine === engine &&
        result?.dir &&
        !result.canceled
      )
        latest.current.changeBackend({ cwd: result.dir });
    } catch {
      if (alive.current)
        setPickError(
          zh
            ? '无法打开文件夹选择器，请重试或输入路径。'
            : 'Could not open the folder picker. Retry or enter a path.'
        );
    }
  };
  if (!editable && !cliSession) return null;
  return (
    <details
      className="bot-profile-section bot-profile-engine-section"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary className="bot-disclosure-summary">{zh ? '高级设置' : 'Advanced settings'}</summary>
      {cliSession && (
        <section aria-label={zh ? 'CLI 执行设置' : 'CLI execution settings'}>
          <dl>
            <dt>{zh ? '执行引擎' : 'Execution Engine'}</dt>
            <dd>
              {originalBackend.engine === 'codex-cli'
                ? 'OpenAI CLI'
                : originalBackend.engine === 'claude-code'
                  ? 'Claude Code'
                  : 'CLI'}
            </dd>
            <dt>{zh ? '工作目录' : 'Working directory'}</dt>
            <dd>{originalBackend.cwd || (zh ? '默认目录' : 'Default directory')}</dd>
          </dl>
        </section>
      )}
      {editable && (
        <>
          <label htmlFor={`${id}-engine`}>{zh ? '执行引擎' : 'Execution Engine'}</label>
          <select
            id={`${id}-engine`}
            className="bot-modal-input"
            value={backend.engine}
            disabled={busy || engineLocked}
            aria-describedby={engineLocked ? `${id}-engine-locked` : undefined}
            onChange={(event) =>
              changeBackend({ engine: event.target.value as BotExecutionEngine })
            }
          >
            <option value="oriaCore">{zh ? 'Oria 内置引擎' : 'Oria Core'}</option>
            <option value="codex-cli">OpenAI CLI</option>
            <option value="claude-code">Claude Code</option>
          </select>
          {engineLocked && (
            <p id={`${id}-engine-locked`} className="bot-info-detail">
              {engineLockedHint}
            </p>
          )}
          {backend.engine !== 'oriaCore' && (
            <>
              <label htmlFor={`${id}-cwd`}>{zh ? '工作目录' : 'Working directory'}</label>
              {typeof window !== 'undefined' &&
                window.electronAPI?.modelSettings?.pickDefaultProjectDir && (
                  <button type="button" onClick={() => void pickDirectory()}>
                    {zh ? '选择文件夹' : 'Choose folder'}
                  </button>
                )}
              <input
                id={`${id}-cwd`}
                type="text"
                value={backend.cwd ?? ''}
                placeholder={zh ? '可选路径' : 'Optional path'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => changeBackend({ cwd: event.target.value })}
              />
            </>
          )}
          {pickError && <p role="alert">{pickError}</p>}
        </>
      )}
      {expanded && editable && backend.engine === 'oriaCore' && (
        <BotRuntimeSummary profile={profile} zh={zh} />
      )}
    </details>
  );
}
