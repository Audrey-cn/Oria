import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { useRef, useState } from 'react';

import { VaultSecretCard, type VaultSecretCardProps } from '../../../shared/ui/VaultSecretCard';
import { SudoPrivilegeCard } from '../../../shared/ui/SudoPrivilegeCard';
import { tLang } from '../../../shared/i18n';
import type { OriaCorePendingPrompt } from '../model/types';

/**
 * Question bodies the Oria Core gateway actually sends: `question` as a plain
 * string (legacy), or `questions[].question` (clarify tool shape). R11-D08:
 * falling back to the raw `kind` made the card show only "clarify".
 */
function questionTexts(payload: Record<string, unknown>): string[] {
  const texts: string[] = [];
  if (typeof payload.question === 'string' && payload.question.trim()) {
    texts.push(payload.question);
  }
  if (Array.isArray(payload.questions)) {
    for (const entry of payload.questions) {
      const text =
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && 'question' in entry
            ? (entry as { question: unknown }).question
            : undefined;
      if (typeof text === 'string' && text.trim()) texts.push(text);
    }
  }
  return texts;
}

function promptDescription(prompt: OriaCorePendingPrompt, language: string): string {
  const questions = questionTexts(prompt.payload);
  if (questions.length > 0) return questions.join('\n');
  return typeof prompt.payload.prompt === 'string'
    ? prompt.payload.prompt
    : typeof prompt.payload.command === 'string'
      ? prompt.payload.command
      : language.startsWith('zh')
        ? '请回复后继续。'
        : 'Reply to continue.';
}

export function ApprovalPrompt({
  prompt,
  language,
  onRespond,
  profile,
  projectPath,
  onSealed,
  embedded = false,
}: {
  embedded?: boolean;
  prompt: OriaCorePendingPrompt;
  language: string;
  onRespond: VaultSecretCardProps['onRespond'];
  profile?: string | null;
  projectPath?: string | null;
  onSealed?: VaultSecretCardProps['onSealed'];
}) {
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const choices =
    prompt.kind === 'clarify' && Array.isArray(prompt.payload.choices)
      ? [
          ...new Set(
            prompt.payload.choices.filter((choice): choice is string => typeof choice === 'string')
          ),
        ]
      : [];
  const multi = prompt.payload.multi_select === true;
  const description = promptDescription(prompt, language);
  const zh = language.startsWith('zh');
  const title = tLang(
    language,
    `oriaCore.prompt.title.${prompt.kind}`,
    zh ? '需要回复' : 'Response needed'
  );
  const respond = async (answer: string) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onRespond(answer);
    } catch {
      setError(zh ? '暂时无法发送回复，请重试。' : 'Could not send your response. Try again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (prompt.kind === 'secret' || prompt.kind === 'sudo') {
    return (
      <section
        data-oria-core-prompt={prompt.kind}
        role="alertdialog"
        aria-label={title}
        className="pointer-events-auto mx-auto w-full max-w-[var(--thread-content-max-width)]"
      >
        <span className="sr-only">{title}</span>
        {prompt.kind === 'secret' ? (
          <>
            {typeof prompt.payload.prompt === 'string' && (
              <p className="mb-1 text-sm text-text-200">{prompt.payload.prompt}</p>
            )}
            <CardErrorBoundary language={language}>
              <VaultSecretCard
                envVar={typeof prompt.payload.env_var === 'string' ? prompt.payload.env_var : ''}
                vaultSupported={prompt.payload.vaultSupported !== false}
                profile={profile}
                projectPath={projectPath}
                language={language}
                onRespond={onRespond}
                onSealed={onSealed}
              />
            </CardErrorBoundary>
          </>
        ) : (
          <CardErrorBoundary language={language}>
            <SudoPrivilegeCard
              command={typeof prompt.payload.command === 'string' ? prompt.payload.command : ''}
              language={language}
              onRespond={onRespond}
            />
          </CardErrorBoundary>
        )}
      </section>
    );
  }
  return (
    <section
      data-oria-core-prompt={prompt.kind}
      role={embedded ? 'region' : 'alertdialog'}
      aria-label={title}
      aria-describedby={`oria-core-${prompt.kind}-description`}
      className={
        embedded
          ? 'workbench-inline-question'
          : 'pointer-events-auto mx-auto w-full max-w-[var(--thread-content-max-width)] rounded-[var(--oria-card-radius)] border border-[var(--oria-card-border)] bg-[var(--oria-card-surface)] p-[var(--oria-card-padding)]'
      }
    >
      {!embedded && (
        <div className="flex items-center gap-2 text-[12px] font-medium text-text-400">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
          <span>{title}</span>
        </div>
      )}
      <p
        id={`oria-core-${prompt.kind}-description`}
        className="whitespace-pre-wrap text-[13px] leading-5 text-text-100"
      >
        {description}
      </p>
      {error ? (
        <p role="alert" className="mt-2 break-words text-xs text-danger">
          {error}
        </p>
      ) : null}
      {choices.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={submitting}
              aria-pressed={selected.includes(choice)}
              className="rounded-lg border border-border-subtle bg-control/60 px-3 py-1.5 text-xs text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 aria-pressed:border-accent aria-pressed:bg-accent/15 aria-pressed:text-text-100"
              onClick={() => {
                setValue('');
                setSelected((current) => {
                  if (current.includes(choice)) return current.filter((item) => item !== choice);
                  return multi ? [...current, choice] : [choice];
                });
              }}
            >
              {choice}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className={`flex items-center gap-2 ${choices.length ? 'mt-3 border-t border-border-subtle pt-3' : 'mt-3'}`}
        onSubmit={(event) => {
          event.preventDefault();
          const answer = selected.length ? (multi ? JSON.stringify(selected) : selected[0]) : value;
          void respond(answer);
        }}
      >
        <input
          aria-label={zh ? '回复' : 'Your response'}
          type="text"
          disabled={submitting}
          value={value}
          onChange={(event) => {
            setSelected([]);
            setValue(event.target.value);
          }}
          className="h-8 min-w-0 flex-1 rounded-[var(--oria-card-radius-inner)] border border-border-subtle bg-app/80 px-3 text-[13px] text-text-100 outline-none transition-colors focus:border-accent"
        />
        <button
          type="submit"
          disabled={submitting || (!selected.length && !value.trim())}
          className="h-[var(--oria-card-action-height)] shrink-0 rounded-[var(--oria-card-radius-control)] bg-accent px-4 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
        >
          {tLang(language, 'oriaCore.prompt.submit')}
        </button>
        <button
          type="button"
          disabled={submitting}
          className="h-[var(--oria-card-action-height)] shrink-0 rounded-[var(--oria-card-radius-control)] border border-border-subtle bg-control/60 px-3 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
          onClick={() => void respond('')}
        >
          {tLang(language, 'oriaCore.prompt.skip')}
        </button>
      </form>
    </section>
  );
}
