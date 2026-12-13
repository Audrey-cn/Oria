import { useEffect, useId, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, CornerLeftDown, Moon, Settings2 } from 'lucide-react';
import { dreamOutcome } from '../../../shared/lib/dreamOutcome';
import {
  getCachedMemoryVaultList,
  invalidateMemoryVaultListCache,
} from '../../../shared/lib/memoryVaultCache';
import type { DreamRunStatus, DreamSpark } from '../../../types/electron-api-features';
import { chooseWelcomeInspiration } from '../model/welcomeInspiration';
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
  return (
    <article data-welcome-entry="spark">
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
          <BookOpen size={14} strokeWidth={1.75} aria-hidden />
          {zh ? `关联的 ${count} 条记录` : `${count} linked notes`}
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          className="wb-welcome-action"
          type="button"
          title={idea.actionPrompt}
          onClick={() => onInsert(idea)}
        >
          <CornerLeftDown size={14} strokeWidth={1.75} aria-hidden />
          {hasDraft
            ? zh
              ? '追加到下方输入框'
              : 'Append to current draft'
            : zh
              ? '把请求填入下方输入框'
              : 'Insert request into message'}
        </button>
      </div>
      <div id={detailsId} hidden={!expanded}>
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
  const label = zh ? '夜间灵感' : 'Nightly inspirations';
  const settings = zh ? '记忆设置' : 'Memory settings';
  const readError = enabled && source.state === 'error';
  const last =
    manualRun && (!source.lastRun || manualRun.ranAt > source.lastRun.ranAt)
      ? manualRun
      : source.lastRun;
  const overlapping = !idea && chooseWelcomeInspiration(source.sparks, []);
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
  function hint() {
    if (!enabled)
      return zh ? '了解如何从两条笔记发现新线索' : 'See how two notes can reveal a connection';
    if (running) return zh ? '正在整理…' : 'Consolidating…';
    if (readError) return zh ? '暂时无法读取夜间灵感' : 'Could not read nightly inspirations';
    if (source.state === 'loading') return zh ? '正在读取灵感…' : 'Reading inspirations…';
    if (overlapping)
      return zh ? '最新发现已包含在上方推荐中' : 'Already covered by the suggestions above';
    if (last && last.outcome !== 'generated' && Date.now() - Date.parse(last.ranAt) < 86400000)
      return dreamOutcome(last, zh);
    if (source.sparks.length) return zh ? '暂无通过核验的新灵感' : 'No new verified insights';
    return zh ? '最近没有新发现' : 'No new discoveries';
  }
  const statusText = idea ? project : hint();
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
          {statusText && <span>{statusText}</span>}
          <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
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
          {idea && <span>{hint()}</span>}
          <button type="button" onClick={() => void source.refresh()}>
            {zh ? '重新读取' : 'Reload'}
          </button>
        </div>
      )}
      {idea && (
        <IdeaBody key={idea.id} idea={idea} hasDraft={hasDraft} zh={zh} onInsert={onInsert} />
      )}
      <div id={detailsId} hidden={!expanded} className="wb-night-detail">
        {!enabled ? (
          <>
            <p>
              {zh
                ? 'Oria 会把不同类别的相关笔记放在一起，帮你发现可能漏掉的联系。'
                : 'Oria helps you spot connections between notes in different categories.'}
            </p>
            <p>
              {zh
                ? '开启后，Oria 会在空闲时把相关笔记的标题、类别和摘要发送给你配置的模型。每轮最多调用 4 次，可能产生费用。'
                : 'When enabled, Oria sends related note titles, categories and summaries to your configured model while idle. Each run may make up to 4 calls. Model charges may apply.'}
            </p>
            <button type="button" className="wb-welcome-link" onClick={onSettings}>
              {settings}
            </button>
          </>
        ) : (
          <>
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
                {last.calls !== undefined &&
                  (zh
                    ? ` · 调用 ${last.calls} 次，其中纠错 ${last.repairs ?? 0} 次`
                    : ` · Model calls: ${last.calls}, corrections: ${last.repairs ?? 0}`)}
                {!!last.recoveries &&
                  (zh ? `，补答 ${last.recoveries} 次` : `, answer retries: ${last.recoveries}`)}
                {statusText !== dreamOutcome(last, zh) && ` · ${dreamOutcome(last, zh)}`}
              </p>
            )}
            <p>
              {zh
                ? '仅展示近 24 小时内有两条记忆支持、且与上方推荐不重复的发现。'
                : 'Shows one insight from the last 24 hours, backed by two notes and distinct from the suggestions above.'}
            </p>
            {modelReady ? (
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
            ) : (
              modelReady === false && (
                <button type="button" className="wb-welcome-link" onClick={onSettings}>
                  {zh ? '连接模型以整理灵感' : 'Connect a model to consolidate'}
                </button>
              )
            )}
            {feedback && <p role="status">{feedback}</p>}
          </>
        )}
      </div>
    </section>
  );
}
