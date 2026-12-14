import type { BotLanguage } from './types';

export type BotCustodyRetryPreset = 'default' | '3' | '5' | '8' | '12';

const STORAGE_KEY = 'oria:bot-custody-retry-limit:v1';
const VALID_PRESETS = new Set<BotCustodyRetryPreset>(['default', '3', '5', '8', '12']);

export interface BotCustodyRetryOption {
  value: BotCustodyRetryPreset;
  maxRetries?: number;
  label: Record<BotLanguage, string>;
}

export const BOT_CUSTODY_RETRY_OPTIONS: readonly BotCustodyRetryOption[] = [
  {
    value: 'default',
    label: {
      zh: '跟随档位默认（标准 5 次 / 过夜 8 次）',
      en: 'Follow tier default (Standard 5 / Overnight 8)',
    },
  },
  {
    value: '3',
    maxRetries: 3,
    label: {
      zh: '保守（最多 3 次）',
      en: 'Conservative (up to 3 retries)',
    },
  },
  {
    value: '5',
    maxRetries: 5,
    label: {
      zh: '标准（最多 5 次）',
      en: 'Standard (up to 5 retries)',
    },
  },
  {
    value: '8',
    maxRetries: 8,
    label: {
      zh: '耐力（最多 8 次）',
      en: 'Endurance (up to 8 retries)',
    },
  },
  {
    value: '12',
    maxRetries: 12,
    label: {
      zh: '高容错（最多 12 次）',
      en: 'High resilience (up to 12 retries)',
    },
  },
];

function readPresetMap(): Record<string, BotCustodyRetryPreset> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, BotCustodyRetryPreset> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && VALID_PRESETS.has(value as BotCustodyRetryPreset)) {
        result[key] = value as BotCustodyRetryPreset;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function readBotCustodyRetryPreset(botId: string): BotCustodyRetryPreset {
  const key = botId.trim();
  if (!key) return 'default';
  return readPresetMap()[key] ?? 'default';
}

export function writeBotCustodyRetryPreset(botId: string, preset: BotCustodyRetryPreset): void {
  const key = botId.trim();
  if (!key || typeof window === 'undefined' || !VALID_PRESETS.has(preset)) return;
  try {
    const map = readPresetMap();
    if (preset === 'default') {
      delete map[key];
    } else {
      map[key] = preset;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
}

export function resolveBotCustodyMaxRetries(botId: string): number | undefined {
  const preset = readBotCustodyRetryPreset(botId);
  const found = BOT_CUSTODY_RETRY_OPTIONS.find((item) => item.value === preset);
  return found?.maxRetries;
}
