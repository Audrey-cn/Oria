import { useId } from 'react';
import type { ReactNode } from 'react';
import { recommendedProposalOption, type ProposalOption } from '../lib/proposal';
import './proposal-card.css';

export function ProposalOptionPicker({
  language,
  options,
  selectedOptionId,
  onSelect,
}: {
  language: 'zh' | 'en';
  options?: ProposalOption[];
  selectedOptionId?: string;
  onSelect: (id: string) => void;
}) {
  const name = useId();
  if (!options || options.length < 2) return null;
  const recommended = recommendedProposalOption(options);
  const selected = selectedOptionId ?? recommended?.id;
  return (
    <div
      className="ncc-proposal-options"
      role="radiogroup"
      aria-label={language === 'zh' ? '选择方案' : 'Select option'}
    >
      {options.map((option) => (
        <label key={option.id} className="ncc-proposal-option" title={option.label}>
          <input
            type="radio"
            name={name}
            checked={option.id === selected}
            onChange={() => onSelect(option.id)}
          />
          <span>
            {option.label}
            {option.id === recommended?.id &&
              !/推荐|\brecommended\b/i.test(option.label) &&
              (language === 'zh' ? ' · 推荐' : ' · Recommended')}
          </span>
        </label>
      ))}
    </div>
  );
}

export function ProposalReviewFooter({ children }: { children: ReactNode }) {
  return (
    <footer
      className="flex shrink-0 items-center justify-end gap-2 border-t border-border-subtle bg-panel/95 px-4 py-2.5 backdrop-blur"
      data-proposal-review-footer
    >
      {children}
    </footer>
  );
}
