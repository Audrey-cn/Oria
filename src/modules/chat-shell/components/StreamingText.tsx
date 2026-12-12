import { dispatchTerminalCommand } from '../../../shared/events/workbenchEvents';
import { memo } from 'react';
import { MarkdownRenderer, type FileArtifactTarget } from './MarkdownRenderer';
import type { AppSettings } from '../../../types';

interface StreamingTextProps {
  text: string;
  isStreaming: boolean;
  language: AppSettings['language'];
  fileArtifacts?: FileArtifactTarget[];
  onOpenFile?: (filePath: string) => void;
  sessionId?: string;
  hoistProposals?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
}

// Codex 无闪烁光标（chatgpt-thread-visibility StreamingMarkdown：词级 stagger fade 即"光标"，§7.3）；
// 消息出现动画 animate-fade-in 与 2400ms 高亮（B7）保留不动。
function StreamingTextComponent({
  text,
  isStreaming,
  language,
  fileArtifacts = [],
  onOpenFile,
  sessionId,
  onOpenArtifact,
  hoistProposals,
}: StreamingTextProps) {
  const hasText = text.length > 0;

  if (!hasText && !isStreaming) return null;

  return (
    <div className="animate-fade-in text-lg leading-6">
      {hasText ? (
        <MarkdownRenderer
          content={text}
          hoistProposals={hoistProposals}
          language={language}
          fileArtifacts={fileArtifacts}
          onOpenFile={onOpenFile}
          sessionId={sessionId}
          isStreaming={isStreaming}
          onOpenArtifact={onOpenArtifact}
          onRunInTerminal={(command, targetSessionId, language) => {
            dispatchTerminalCommand({ sessionId: targetSessionId, command, language });
          }}
        />
      ) : null}
    </div>
  );
}

export const StreamingText = memo(StreamingTextComponent);
