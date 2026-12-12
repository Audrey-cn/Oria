import { Check, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { shouldSubmitMultilineInput } from '../../../shared/utils';

interface MessageEditorProps {
  originalContent: string;
  onSave: (newContent: string) => void;
  onCancel: () => void;
}

export function MessageEditor({ originalContent, onSave, onCancel }: MessageEditorProps) {
  const [content, setContent] = useState(originalContent);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (shouldSubmitMultilineInput(event)) {
        event.preventDefault();
        if (content.trim()) {
          onSave(content.trim());
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    },
    [content, onSave, onCancel]
  );

  return (
    <div className="w-full max-w-[680px] rounded-md border border-accent bg-panel p-2">
      <textarea
        ref={textareaRef}
        value={content}
        onChange={(event) => setContent(event.target.value)}
        onKeyDown={handleKeyDown}
        className="w-full resize-none bg-transparent text-[14px] leading-6 text-text-100 outline-none"
        rows={Math.max(2, content.split('\n').length)}
        autoFocus
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-text-400 transition-colors hover:bg-control-hover"
        >
          <X size={14} />
        </button>
        <button
          type="button"
          onClick={() => {
            if (content.trim()) {
              onSave(content.trim());
            }
          }}
          disabled={!content.trim()}
          className="flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 text-xs text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
        >
          <Check size={14} />
        </button>
      </div>
    </div>
  );
}
