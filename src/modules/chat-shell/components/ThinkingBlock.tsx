import { useTurnDisclosure } from './TurnDisclosure';
// Thinking uses a quiet disclosure row; expanded content follows a left guide.
// Running previews auto-scroll; completed segments collapse to「已思考 N 秒」.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import { MarkdownRenderer } from './MarkdownRenderer';
import type { AppSettings } from '../../../types';

interface ThinkingBlockCopy {
  running: (elapsed: string) => string;
  done: string;
  doneWithElapsed(elapsed: string): string;
  expandFull: string;
  collapseFull: string;
}

export const thinkingBlockCopy: Record<'zh' | 'en', ThinkingBlockCopy> = {
  zh: {
    running: (elapsed) => `思考中… ${elapsed}`,
    done: '已完成思考',
    doneWithElapsed: (elapsed) => `已思考 ${elapsed}`,
    expandFull: '展开阅读全文',
    collapseFull: '收起思考全文',
  },
  en: {
    running: (elapsed) => `Thinking… ${elapsed}`,
    done: 'Thought',
    doneWithElapsed: (elapsed) => `Thought for ${elapsed}`,
    expandFull: 'Expand to read full thinking',
    collapseFull: 'Collapse full thinking',
  },
};

export function formatThinkingElapsed(elapsedMs: number, isZh: boolean): string {
  const seconds = Math.max(1, Math.round(elapsedMs / 1000));
  if (seconds < 60) return isZh ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return isZh ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`;
}

const COLLAPSE_TRANSITION = '300ms cubic-bezier(0.19, 1, 0.22, 1)';
/** ~4–6 lines at chat size */
const PREVIEW_MAX_CLASS = 'max-h-[7.5rem]';
const FULL_MAX_CLASS = 'max-h-[40dvh]';

interface ThinkingBlockProps {
  text: string;
  isThinking: boolean;
  disclosureId?: string;
  waitingForInput?: boolean;
  elapsedMs?: number;
  /** Epoch ms when thinking started — drives live timer while running. */
  startedAt?: number | null;
  language: AppSettings['language'];
}

// Solid foreground — never opacity-animated (run4 blank-box root cause
// was stream-fade opacity:0 re-triggered on every reasoning delta).
const THINKING_MD_ROOT_CLASS =
  'text-text-300 [&_*]:text-text-300 break-words text-sm [&_*]:text-sm ' +
  '[&_code]:text-text-300 [&_pre]:text-text-300 [&_a]:text-accent ' +
  '[&>h1]:mt-2 [&>h2]:mt-2 [&>h3]:mt-2 [&>h1+*]:mt-1 [&>h2+*]:mt-1 [&>h3+*]:mt-1 [&>p+p]:mt-1';

const THINKING_MD_COMPONENTS = {
  p: (props: { children?: ReactNode }) => <p className="m-0">{props.children}</p>,
  h1: (props: { children?: ReactNode }) => <h1 className="m-0 font-semibold">{props.children}</h1>,
  h2: (props: { children?: ReactNode }) => <h2 className="m-0 font-semibold">{props.children}</h2>,
  h3: (props: { children?: ReactNode }) => <h3 className="m-0 font-semibold">{props.children}</h3>,
  ul: (props: { children?: ReactNode }) => (
    <ul className="my-0 list-disc ps-4">{props.children}</ul>
  ),
  ol: (props: { children?: ReactNode }) => (
    <ol className="my-0 list-decimal ps-4">{props.children}</ol>
  ),
  li: (props: { children?: ReactNode }) => <li className="m-0">{props.children}</li>,
};

export function ThinkingBlock({
  text,
  isThinking,
  disclosureId,
  waitingForInput,
  elapsedMs,
  startedAt,
  language,
}: ThinkingBlockProps): ReactNode {
  const isZh = language === 'zh';
  const copy = thinkingBlockCopy[isZh ? 'zh' : 'en'];
  const hasContent = text.trim().length > 0;
  // Running: open by default (preview). Complete: collapsed by default.
  const [expanded, setExpanded] = useTurnDisclosure(disclosureId, isThinking);
  const [fullView, setFullView] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);

  // Live timer while running
  useEffect(() => {
    if (!isThinking) return;
    const origin = startedAt ?? Date.now();
    const tick = () => setLiveElapsedMs(Math.max(0, Date.now() - origin));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [isThinking, startedAt]);

  const label = waitingForInput
    ? isZh
      ? '等待你的回复'
      : 'Waiting for your response'
    : isThinking
      ? copy.running(formatThinkingElapsed(liveElapsedMs || elapsedMs || 1000, isZh))
      : elapsedMs != null
        ? copy.doneWithElapsed(formatThinkingElapsed(elapsedMs, isZh))
        : copy.done;

  const bodyOpen = hasContent && expanded;

  useEffect(() => {
    if (!isThinking || fullView || !bodyOpen) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, isThinking, fullView, bodyOpen]);

  useEffect(() => {
    if (!bodyOpen) {
      setOverflowing(false);
      return;
    }
    const el = measureRef.current;
    if (!el) return;
    const measure = () => setOverflowing(el.scrollHeight > 121);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, bodyOpen]);

  const bodyStyle: CSSProperties = {
    transition: `grid-template-rows ${COLLAPSE_TRANSITION}, opacity ${COLLAPSE_TRANSITION}`,
    opacity: bodyOpen ? 1 : 0,
    pointerEvents: bodyOpen ? 'auto' : 'none',
  };

  const maxHClass = fullView ? FULL_MAX_CLASS : PREVIEW_MAX_CLASS;
  const canToggle = hasContent || isThinking;

  return (
    <div
      data-thinking-block
      data-thinking-status={waitingForInput ? 'waiting' : isThinking ? 'running' : 'complete'}
      data-thinking-expanded={expanded ? 'true' : 'false'}
      data-thinking-expanded-full={fullView ? 'true' : 'false'}
      data-thinking-raw-len={text.replace(/\s+/g, '').length}
      className="min-w-0 text-text-400"
    >
      <button
        type="button"
        className={
          'group/thinking-header flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-start ' +
          'transition-colors hover:bg-control/30 focus-visible:outline-none focus-visible:ring-2 ' +
          'focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-default'
        }
        aria-expanded={hasContent ? expanded : undefined}
        disabled={!canToggle}
        onClick={() => {
          if (!hasContent && isThinking) return;
          if (hasContent) setExpanded(!expanded);
        }}
      >
        {hasContent ? (
          <span
            aria-hidden="true"
            className={
              'inline-block shrink-0 text-text-500 transition-transform duration-300 ' +
              (expanded ? 'rotate-90 opacity-100' : 'opacity-70')
            }
          >
            ›
          </span>
        ) : null}
        {isThinking && <OriaThinkingMascot state="thinking" size={15} />}
        <span
          data-thinking-label
          className={
            'min-w-0 flex-1 truncate text-[13px] font-medium ' +
            (isThinking ? 'text-text-300' : 'text-text-400')
          }
        >
          {label}
        </span>
      </button>
      <div
        inert={!bodyOpen}
        aria-hidden={!bodyOpen}
        className={bodyOpen ? 'grid grid-rows-[1fr]' : 'grid grid-rows-[0fr]'}
        style={bodyStyle}
      >
        <div className="min-h-0 overflow-hidden">
          <div
            data-thinking-guide
            className="relative my-1 ml-1.5 border-l border-border-subtle pl-3 py-1"
          >
            <div ref={scrollRef} data-thinking-scroll className={'overflow-y-auto ' + maxHClass}>
              <div ref={measureRef} data-thinking-body className="relative">
                <MarkdownRenderer
                  allowProposals={false}
                  content={text}
                  language={language}
                  isStreaming={false}
                  rootClassName={THINKING_MD_ROOT_CLASS}
                  components={THINKING_MD_COMPONENTS}
                />
              </div>
            </div>
            {bodyOpen && overflowing ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-7 justify-end bg-gradient-to-t from-bg-200 to-transparent px-3">
                <button
                  type="button"
                  className="pointer-events-auto flex h-7 w-9 cursor-pointer items-end justify-center pb-1 text-text-100/50 transition-colors hover:text-text-100"
                  aria-expanded={fullView}
                  aria-label={fullView ? copy.collapseFull : copy.expandFull}
                  onClick={() => setFullView((v) => !v)}
                >
                  <ChevronDown
                    className={'h-3.5 w-3.5 transition-transform' + (fullView ? ' rotate-180' : '')}
                  />
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
