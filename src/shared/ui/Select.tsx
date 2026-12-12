import React, { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { useSettingsFieldA11y } from './SettingsField';

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  options: SelectOption[];
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  invalid?: boolean;
  invalidMessage?: string;
  labelId?: string;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export default function Select({
  options,
  value,
  onChange,
  placeholder = 'Select...',
  className = '',
  disabled = false,
  invalid = false,
  invalidMessage,
  labelId,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
}: SelectProps) {
  const generatedId = useId();
  const fieldA11y = useSettingsFieldA11y();
  const controlId = id ?? fieldA11y?.controlId ?? `${generatedId}-control`;
  const errorId = invalidMessage ? `${controlId}-error` : undefined;
  const describedBy =
    [ariaDescribedBy ?? fieldA11y?.descriptionId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="relative inline-block w-full">
      <select
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        disabled={disabled}
        id={controlId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : (ariaLabelledBy ?? labelId ?? fieldA11y?.labelId)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={`h-9 w-full appearance-none rounded-md border bg-control text-sm text-text-primary px-3 pr-8 shadow-control transition-colors hover:bg-control-hover focus:outline-none focus:ring-1 disabled:cursor-not-allowed disabled:opacity-50 ${invalid ? 'border-danger focus:ring-danger/20' : 'border-border focus:ring-accent/15'} ${className}`}
      >
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-text-500" />
      {invalid && invalidMessage && (
        <p id={errorId} className="mt-1 text-xs text-danger">
          {invalidMessage}
        </p>
      )}
    </div>
  );
}
