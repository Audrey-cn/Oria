import { useState, useRef, KeyboardEvent, useEffect, useCallback } from 'react';
import { CompanionApp, CompanionPopoverApp } from './companion/CompanionApp';
import { BRAND } from './shared/brand';

function isQuickWindowFocused() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

const ClassicQuickApp: React.FC = () => {
  const [input, setInput] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [loading, setLoading] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAutoClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  // Listen for streaming updates from the agent
  useEffect(() => {
    const api = window.electronAPI?.agent;
    if (!api) return;

    const unsubDelta = api.onDelta?.((data) => {
      setStreamingText(data.accumulated ?? '');
    });

    const unsubEnd = api.onFinish?.((data) => {
      setStreamingText(data.content ?? '');
      setIsDone(true);
      setLoading(false);

      // Auto-close after showing response for 3 seconds
      cancelAutoClose();
      if (!isQuickWindowFocused()) return;
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        if (isQuickWindowFocused()) window.electronAPI?.toggleQuickWindow?.();
      }, 3000);
    });

    const unsubError = api.onError?.(() => {
      setStreamingText('发送失败，请重试');
      setLoading(false);
    });

    window.addEventListener('blur', cancelAutoClose);
    return () => {
      unsubDelta?.();
      unsubEnd?.();
      unsubError?.();
      window.removeEventListener('blur', cancelAutoClose);
      cancelAutoClose();
    };
  }, [cancelAutoClose]);

  const handleKeyDown = useCallback(
    async (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const trimmed = input.trim();
        if (!trimmed || loading) return;

        cancelAutoClose();
        setLoading(true);
        setStreamingText('');
        setIsDone(false);

        try {
          const sendQuickMessage = window.electronAPI?.sendQuickMessage;
          if (sendQuickMessage) {
            await sendQuickMessage(trimmed);
          } else {
            setStreamingText(
              `收到：${trimmed}\n\n预览模式 - 启动 Electron 后消息将通过 Agent 处理。`
            );
            setIsDone(true);
            setLoading(false);
          }
        } catch {
          setStreamingText('发送失败，请重试');
          setLoading(false);
        } finally {
          setInput('');
        }
      } else if (e.key === 'Escape') {
        cancelAutoClose();
        if (!e.repeat && isQuickWindowFocused()) window.electronAPI?.toggleQuickWindow?.();
      }
    },
    [cancelAutoClose, input, loading]
  );

  return (
    <div
      className="container flex flex-row items-start rounded-2xl bg-gradient-to-b from-[hsl(var(--panel-bg-elevated))] to-[hsl(var(--app-bg))] p-2"
      style={{ minHeight: streamingText ? 120 : 56 }}
    >
      <div className="flex h-14 w-14 shrink-0 items-center justify-center">
        <svg aria-label="Oria" width="24" height="24" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <ellipse
            cx="12"
            cy="12"
            rx="10"
            ry="5"
            stroke="currentColor"
            transform="rotate(-35 12 12)"
          />
          <circle cx="19" cy="6" r="1.5" fill="currentColor" />
        </svg>
      </div>
      <div className="input-box flex min-h-14 flex-1 flex-col items-stretch">
        <textarea
          ref={inputRef}
          id="prompt-input"
          placeholder={`给 ${BRAND.brandName} 发送消息`}
          maxLength={16384}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          className="block min-h-6 w-full flex-auto resize-none overflow-y-hidden border-0 bg-transparent p-2 font-sans text-base font-normal text-[var(--text-primary)] outline-none"
        />
        {loading && !streamingText && (
          <div className="px-2 py-1 text-xs text-[var(--text-secondary)]">处理中...</div>
        )}
        {streamingText && (
          <div className="whitespace-pre-wrap px-2 pt-1 text-[13px] leading-[1.4] text-[var(--text-primary)]">
            {streamingText}
          </div>
        )}
        {isDone && (
          <div className="px-2 pb-1 text-[10px] text-[var(--text-secondary)]">
            3 秒后自动关闭 · 按 Esc 立即关闭
          </div>
        )}
      </div>
    </div>
  );
};

const QuickApp = () => {
  switch (new URLSearchParams(window.location.search).get('mode')) {
    case 'companion':
      return <CompanionApp />;
    case 'companion-popover':
      return <CompanionPopoverApp />;
    default:
      return <ClassicQuickApp />;
  }
};

export default QuickApp;
