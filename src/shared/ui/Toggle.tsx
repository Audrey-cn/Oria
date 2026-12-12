import React from 'react';
import { useSettingsFieldA11y } from './SettingsField';

interface ToggleProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export default function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
}: ToggleProps) {
  const fieldA11y = useSettingsFieldA11y();
  const explicitLabel = ariaLabel ?? label;

  return (
    <div
      className={`inline-flex items-center gap-2 ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={explicitLabel}
        aria-labelledby={explicitLabel ? undefined : (ariaLabelledBy ?? fieldA11y?.labelId)}
        aria-describedby={ariaDescribedBy ?? fieldA11y?.descriptionId}
        id={id ?? fieldA11y?.controlId}
        disabled={disabled}
        onClick={() => onChange?.(!checked)}
        className={`relative inline-flex h-5 w-9 items-center rounded-full border transition-colors duration-200 focus:outline-none focus:ring-1 focus:ring-accent/15 ${
          checked
            ? 'border-[var(--oria-toggle-checked-border)] bg-[var(--oria-toggle-checked-bg)]'
            : 'border-border bg-control'
        } ${disabled ? '' : 'cursor-pointer'}`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full shadow-control transition-[transform,background-color] duration-200 ${
            checked
              ? 'translate-x-4 bg-[var(--oria-toggle-thumb-checked)]'
              : 'translate-x-0.5 bg-[var(--oria-toggle-thumb-unchecked)]'
          }`}
        />
      </button>
      {label && <span className="text-text-primary text-sm select-none">{label}</span>}
    </div>
  );
}
