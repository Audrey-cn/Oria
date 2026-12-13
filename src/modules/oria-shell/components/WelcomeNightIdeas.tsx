import { useEffect, useId, useState } from 'react';
import { ChevronDown, Moon, Settings2 } from 'lucide-react';
import {
  getCachedMemoryVaultList,
  invalidateMemoryVaultListCache,
} from '../../../shared/lib/memoryVaultCache';
import type { DreamRunStatus, DreamSpark } from '../../../types/electron-api-features';
import type { useWelcomeSparks } from './useWelcomeSparks';

type Props = {
  language: 'zh' | 'en';
  enabled: boolean;
  modelReady: boolean | null;
  source: ReturnType<typeof useWelcomeSparks>;
  idea?: DreamSpark;
  project?: string;
  hasDraft: boolean;
  onSettings: () => void;
  onInsert: (spark: DreamSpark) => void;
};

function LinkedNotes({ idea, zh }: { idea: DreamSpark; zh: boolean }) {
  const [notes, setNotes] = useState<{ title: string; excerpt: string }[] | null>();
  useEffect(() => {
    let current = true;
    void getCachedMemoryVaultList()
      .then((vault) => {
        if (!current) return;
        const sources = new Set(idea.linkedNodeIds);
        setNotes(
          vault?.notes
            .filter((note) => sources.has(note.id) && !note.deleted_at)
            .map((note) => {
              const body = note.body.replace(/\s+/g, ' ').trim();
              return {
                title: note.title,
                excerpt: body.length > 110 ? body.slice(0, 109) + '…' : body,
              };
            }) ?? null
        );
      })
      .catch(() => {
        if (current) setNotes(null);
      });
    return () => {
      current = false;
    };
  }, [idea]);
  return (
    <div className="wb-night-detail">
      {notes === undefined ? (
        <p>{zh ? '正在读取关联记录…' : 'Reading linked notes…'}</p>
      ) : notes === null ? (
        <p>{zh ? '暂时无法读取关联记录' : 'Could not read linked notes'}</p>
      ) : (
        <>
          {notes.map(({ title, excerpt }, index) => (
            <p key={index}>
              <strong>{title}</strong> {excerpt}
            </p>
          ))}
          {notes.length < new Set(idea.linkedNodeIds).size && (
            <p>{zh ? '部分关联记录已不可用' : 'Some linked notes are unavailable'}</p>
          )}
        </>
      )}
      <p>
        <strong>{zh ? '将填入的请求' : 'Draft preview'}</strong> {idea.actionPrompt}
      </p>
    </div>
  );
}

function IdeaBody({
  idea,
  hasDraft,
  onInsert,
  zh,
}: Pick<Props, 'hasDraft' | 'onInsert'> & { idea: DreamSpark; zh: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const count = new Set(idea.linkedNodeIds).size;
  const insertLabel = hasDraft
    ? zh
      ? '追加到下方输入框'
      : 'Append to current draft'
    : zh
      ? '把请求填入下方输入框'
      : 'Insert request into message';
  return (
    <article className="wb-night-spark" data-welcome-entry="spark">
      <button
        className="wb-night-spark-insert"
        type="button"
        aria-label={insertLabel}
        title={idea.actionPrompt}
        onClick={() => onInsert(idea)}
      />
      <h3>{idea.title}</h3>
      <p className="wb-welcome-insight">{idea.insight}</p>
      <div className="wb-night-actions">
        <button
          className="wb-welcome-link"
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(!expanded)}
        >
          {zh ? `关联的 ${count} 条记录` : `${count} linked notes`}
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div id={detailsId} hidden={!expanded} className="wb-night-spark-notes">
        {expanded && <LinkedNotes idea={idea} zh={zh} />}
      </div>
    </article>
  );
}

export function WelcomeNightIdeas({
  language,
  enabled,
  modelReady,
  source,
  idea,
  project,
  hasDraft,
  onSettings,
  onInsert,
}: Props) {
  const zh = language === 'zh';
  const [expanded, setExpanded] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [manualRun, setManualRun] = useState<DreamRunStatus>();
  const detailsId = useId();

  // Stay completely silent on the homepage when there is no verified discovery.
  if (!idea) return null;

  const label = zh ? '夜间灵感' : 'Nightly inspirations';
  const settings = zh ? '记忆设置' : 'Memory settings';
  const readError = enabled && source.state === 'error';
  const last =
    manualRun && (!source.lastRun || manualRun.ranAt > source.lastRun.ranAt)
      ? manualRun
      : source.lastRun;
  const run = async () => {
    if (running) return;
    setRunning(true);
    setFeedback('');
    try {
      const result = await window.electronAPI?.memoryVault?.runDream?.(language);
      if (!result?.ok || (!result.runStatus && result.generationError)) throw new Error();
      setManualRun(result.runStatus);
      if (!result.runStatus)
        setFeedback(
          result.scannedNotes === 0
            ? zh
              ? '记忆库暂时为空。'
              : 'Your memory vault is empty.'
            : zh
              ? '整理完成'
              : 'Consolidation finished.'
        );
      invalidateMemoryVaultListCache();
      await source.refresh();
    } catch {
      setFeedback(
        zh ? '本次整理未完成，可以重试。' : 'Consolidation did not finish. You can try again.'
      );
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="wb-night" aria-label={label}>
      <div className="wb-night-header">
        <button
          type="button"
          className="wb-night-toggle"
          aria-controls={detailsId}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Moon size={15} strokeWidth={1.75} aria-hidden />
          <strong>{label}</strong>
          {project && <span>{project}</span>}
        </button>
        {enabled && (
          <button
            className="wb-night-settings"
            type="button"
            title={settings}
            aria-label={settings}
            onClick={onSettings}
          >
            <Settings2 size={15} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      {readError && (
        <div className="wb-welcome-status">
          <span>{zh ? '暂时无法读取夜间灵感' : 'Could not read nightly inspirations'}</span>
          <button type="button" onClick={() => void source.refresh()}>
            {zh ? '重新读取' : 'Reload'}
          </button>
        </div>
      )}
      <IdeaBody key={idea.id} idea={idea} hasDraft={hasDraft} zh={zh} onInsert={onInsert} />
      <div id={detailsId} hidden={!expanded} className="wb-night-detail">
        {last && (
          <p>
            <time dateTime={last.ranAt}>
              {new Date(last.ranAt).toLocaleString(zh ? 'zh-CN' : 'en', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
            {' · '}
            {zh
              ? `扫描 ${last.scannedNotes} 条记忆，配对 ${last.candidatePairs} 组，返回 ${last.proposals} 条候选`
              : `${last.scannedNotes} notes, ${last.candidatePairs} pairs, ${last.proposals} proposals`}
          </p>
        )}
        <p>
          {zh
            ? '仅展示近 24 小时内有两条记忆支持、且与上方推荐不重复的发现。'
            : 'Shows one insight from the last 24 hours, backed by two notes and distinct from the suggestions above.'}
        </p>
        {modelReady && (
          <button
            type="button"
            className="wb-welcome-link"
            disabled={running}
            onClick={() => void run()}
          >
            {running
              ? zh
                ? '正在整理…'
                : 'Consolidating…'
              : zh
                ? '立即整理一次'
                : 'Run consolidation'}
          </button>
        )}
        {feedback && <p role="status">{feedback}</p>}
      </div>
    </section>
  );
}
