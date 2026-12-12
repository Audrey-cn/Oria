import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';

export interface ChoiceSheetOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

interface ChoiceSheetProps {
  title: string;
  value: string;
  options: readonly ChoiceSheetOption[];
  onSelect(value: string): Promise<boolean | void> | boolean | void;
  onClose(): void;
  language?: 'en' | 'zh';
  children?: ReactNode;
  disabled?: boolean;
}

/** The caller owns the confirmed value. A pending choice is local to this sheet. */
export function ChoiceSheet({
  title,
  value,
  options,
  onSelect,
  onClose,
  language = 'en',
  children,
  disabled,
}: ChoiceSheetProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const previous = document.activeElement;
    const node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal();
    else node.open = true;
    node.querySelector<HTMLButtonElement>('[role="radio"][tabindex="0"]:not(:disabled)')?.focus();
    return () => {
      if (node.open) node.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  async function select(next: string) {
    if (disabled || saving.current || next === value) return;
    saving.current = true;
    setPending(next);
    setError('');
    try {
      const result = onSelect(next);
      if (result && typeof result !== 'boolean') await result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setPending(null);
    }
  }
  const focusableValue =
    options.find((option) => option.value === value && !option.disabled)?.value ??
    options.find((option) => !option.disabled)?.value;
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-modal="true"
      className="bot-choice-sheet"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <h3 id={titleId}>{title}</h3>
        <button type="button" onClick={onClose} aria-label={language === 'zh' ? '关闭' : 'Close'}>
          <X size={16} />
        </button>
      </header>
      <div
        role="radiogroup"
        aria-labelledby={titleId}
        aria-busy={pending !== null}
        className="bot-choice-options"
        onKeyDown={(event) => {
          if (
            !['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)
          )
            return;
          const radios = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')
          );
          const current = radios.indexOf(event.target as HTMLButtonElement);
          if (current < 0) return;
          event.preventDefault();
          const offset = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
          const index =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? radios.length - 1
                : (current + offset + radios.length) % radios.length;
          radios[index].focus();
          radios[index].click();
        }}
      >
        {options.map((option) => {
          const checked = (pending ?? value) === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-label={option.label}
              aria-checked={checked}
              tabIndex={option.value === focusableValue ? 0 : -1}
              disabled={disabled || pending !== null || option.disabled}
              onClick={() => void select(option.value)}
            >
              {option.icon}
              <span>
                {option.label}
                {option.description && <small>{option.description}</small>}
              </span>
              {checked && <Check aria-hidden="true" size={16} />}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="bot-error">
          {formatOriaCoreComposerError(error, language)}
        </p>
      )}
      {children}
    </dialog>
  );
}
