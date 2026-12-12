import type { RunMode } from '../../../types';
import type { Locale } from '../../../shared/i18n';

/** Presentation-only copy. Main-process policy compilation never reads this model. */
export const runModes = {
  zh: [
    { value: 'strict', title: '严格审批' },
    { value: 'standard', title: '智能平衡' },
    { value: 'free', title: '信任模式' },
    { value: 'full-auto', title: '全自动模式' },
  ],
  en: [
    { value: 'strict', title: 'Strict' },
    { value: 'standard', title: 'Balanced' },
    { value: 'free', title: 'Trusted' },
    { value: 'full-auto', title: 'Full Auto' },
  ],
} satisfies Record<Locale, Array<{ value: RunMode; title: string }>>;
