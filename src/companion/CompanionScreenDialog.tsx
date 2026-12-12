import { useLayoutEffect, useRef, useState } from 'react';
import { AppWindow, Monitor, X, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  CompanionScreenLookupResult,
  CompanionScreenSource,
} from '../../electron/shared/companion';
import './companion-attachments.css';

type Screen = Extract<CompanionScreenLookupResult, { ok: true }>;
type Sources = Extract<CompanionScreenLookupResult, { sources: CompanionScreenSource[] }>;

export function CompanionScreenDialog({
  screen,
  choice,
  busy,
  en,
  close,
  select,
}: {
  screen?: Screen;
  choice?: Sources;
  busy: boolean;
  en: boolean;
  close: () => void;
  select: (source: CompanionScreenSource) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [fullSize, setFullSize] = useState(false);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape' && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(dialog.current?.querySelectorAll('button:not(:disabled)') ?? []);
      if (!buttons.length) return;
      const current = buttons.findIndex((item) => item === document.activeElement);
      event.preventDefault();
      const index =
        current < 0
          ? event.shiftKey
            ? buttons.length - 1
            : 0
          : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      (buttons[index] as HTMLButtonElement).focus();
    };
    document.addEventListener('keydown', handle, true);
    return () => document.removeEventListener('keydown', handle, true);
  }, [close]);
  const title = choice
    ? en
      ? 'Choose a capture source'
      : '选择截图来源'
    : en
      ? 'Screenshot preview'
      : '截图预览';
  return (
    <div
      className="companion-screen-dialog"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
    >
      <div className="companion-screen-toolbar">
        <strong>{title}</strong>
        {screen && (
          <button type="button" onClick={() => setFullSize(!fullSize)}>
            {fullSize ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
            {fullSize ? (en ? 'Fit' : '适应窗口') : en ? 'Actual size' : '原始大小'}
          </button>
        )}
        <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={close}>
          <X size={15} />
        </button>
      </div>
      {choice && (
        <>
          <p>
            {choice.unavailable
              ? en
                ? 'That source changed. Choose again.'
                : '所选来源已变化，请重新选择。'
              : en
                ? 'Only the selected source will be attached.'
                : '只会附上你选择的窗口或整屏。'}
          </p>
          <div className="companion-screen-options">
            {choice.sources.map((option) => {
              const entire = option.id.startsWith('screen:');
              const duplicate = choice.sources.some(
                (other) => other.id !== option.id && other.title === option.title
              );
              return (
                <button
                  type="button"
                  key={option.id}
                  disabled={busy}
                  onClick={() => select(option)}
                >
                  {entire ? <Monitor size={16} /> : <AppWindow size={16} />}
                  <span>
                    {!entire && (en ? 'Window · ' : '窗口 · ')}
                    {option.title}
                    {duplicate ? ` · #${option.id.split(':')[1]}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
      {screen && (
        <>
          <p>{screen.title}</p>
          <div className="companion-screen-view" data-full-size={fullSize}>
            <img src={screen.dataUrl} alt={screen.title} />
          </div>
        </>
      )}
    </div>
  );
}
