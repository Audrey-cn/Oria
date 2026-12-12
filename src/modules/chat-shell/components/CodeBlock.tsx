import { useEffect, useMemo } from 'react';
import { ExternalLink, Terminal } from 'lucide-react';
import { FencedCodeBlock, type FencedCodeBlockProps } from '../../../shared/ui/FencedCodeBlock';
import { resolveLocale } from '../../../shared/i18n';
import { artifactSlug, detectArtifact } from '../model/artifact-detect';
import { useArtifactRegistry, useArtifactsForSession } from '../../../stores/useArtifactRegistry';

interface CodeBlockProps extends Omit<FencedCodeBlockProps, 'actions'> {
  sessionId?: string;
  isStreaming?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
  /** Explicit opt-in from an assistant message boundary. Prefill only. */
  onRunInTerminal?: (command: string, sessionId: string, language: string) => void;
}

export function CodeBlock({
  code,
  language,
  uiLanguage,
  sessionId,
  isStreaming,
  onOpenArtifact,
  onRunInTerminal,
}: CodeBlockProps) {
  const zh = resolveLocale(uiLanguage) === 'zh';
  const openArtifact = zh ? '打开预览' : 'Open preview';
  const runInTerminal = zh ? '在终端运行' : 'Run in terminal';
  const detection = useMemo(() => detectArtifact(language, code), [code, language]);
  const sessionRecords = useArtifactsForSession(sessionId);
  const artifactRecord = detection
    ? sessionRecords.find((record) => record.slug === artifactSlug(detection))
    : undefined;

  useEffect(() => {
    if (isStreaming || !sessionId || !detection) return;
    useArtifactRegistry.getState().upsert(sessionId, detection, code);
  }, [code, detection, isStreaming, sessionId]);

  const handleOpenArtifact = () => {
    if (!sessionId || !detection || isStreaming) return;
    const result = useArtifactRegistry.getState().upsert(sessionId, detection, code);
    if (!result) return;
    onOpenArtifact?.(result.artifactId);
  };

  const artifactAction =
    detection && sessionId ? (
      <button
        className="flex h-6 items-center gap-1 rounded-md px-2 text-sm transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-default disabled:opacity-60"
        onClick={handleOpenArtifact}
        disabled={Boolean(isStreaming) || !onOpenArtifact}
        title={openArtifact}
        type="button"
      >
        <ExternalLink size={14} />
        {openArtifact}
        {artifactRecord && artifactRecord.versions.length > 1 ? (
          <span className="tabular-nums opacity-70">v{artifactRecord.versions.length}</span>
        ) : null}
      </button>
    ) : null;

  const terminalAction =
    onRunInTerminal &&
    sessionId &&
    /^(?:shell|bash|sh|zsh)$/i.test(language ?? '') &&
    code.trim() ? (
      <button
        type="button"
        data-run-in-terminal
        onClick={() => onRunInTerminal(code, sessionId, language!)}
        disabled={Boolean(isStreaming)}
        title={runInTerminal}
        className="flex h-6 items-center gap-1 rounded-md px-2 text-sm transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-default disabled:opacity-60"
      >
        <Terminal size={14} />
        {runInTerminal}
      </button>
    ) : null;

  return (
    <FencedCodeBlock
      code={code}
      language={language}
      uiLanguage={uiLanguage}
      actions={
        <>
          {terminalAction}
          {artifactAction}
        </>
      }
    />
  );
}
