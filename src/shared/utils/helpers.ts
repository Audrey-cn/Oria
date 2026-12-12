// 工具函数
export function generateId(): string {
  return Math.random().toString(36).substring(2, 9);
}

export function formatTime(date: Date | string | number, locale = 'zh-CN'): string {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) {
    return '--:--';
  }
  return value.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

const relativeTimeUnits = [
  [24 * 60, 'd'],
  [60, 'h'],
  [1, 'm'],
] as const;

const relativeTimeUnitsZh = [
  [24 * 60, '天前'],
  [60, '小时前'],
  [1, '分钟前'],
] as const;

export function formatRelativeTime(
  value: Date | string | number | null | undefined,
  language: 'zh' | 'en' = 'zh'
): string {
  if (value == null) return '';
  const timestamp = (value instanceof Date ? value : new Date(value)).getTime();
  if (!Number.isFinite(timestamp)) return '';
  const minutes = Math.floor((Date.now() - timestamp) / 60_000);
  const units = language === 'zh' ? relativeTimeUnitsZh : relativeTimeUnits;
  for (const [minutesPerUnit, suffix] of units) {
    if (minutes < minutesPerUnit) continue;
    return `${Math.floor(minutes / minutesPerUnit)}${suffix}`;
  }
  return language === 'zh' ? '刚刚' : 'now';
}

// 战役 B「工具重复收敛」：renderer 侧统一的日期时间格式化实现（与 electron/shared/formatTimestamp.ts
// 分侧共享）。覆盖两类输入契约：
//  - ISO 字符串 / epoch 毫秒（默认）：本地化完整日期时间（dateStyle medium + timeStyle short）
//  - epoch 秒（seconds: true）：仅日期标签（year/month/day，locale 缺省 = 环境默认）
// 空值/非法值时返回 fallback（缺省 ''），与调用方本地实现的兜底语义一一对应。
export interface FormatTimestampOptions {
  /** 输入以 epoch 秒为单位（默认毫秒或 ISO 字符串） */
  seconds?: boolean;
  /** 仅输出日期标签（year/month/day），不输出时间 */
  dateOnly?: boolean;
  /** 本地化区域；缺省使用环境默认 locale */
  locale?: string;
  /** 输入为空或非法时返回的字符串（默认 ''） */
  fallback?: string;
}

export function formatTimestamp(
  value: string | number | null | undefined,
  options: FormatTimestampOptions = {}
): string {
  const { seconds = false, dateOnly = false, locale, fallback = '' } = options;
  if (value === null || value === undefined || value === '') return fallback;
  const date = seconds ? new Date(Number(value) * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  try {
    if (dateOnly) {
      return date.toLocaleDateString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    }
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      date
    );
  } catch {
    return fallback;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API is unavailable.');
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.select();

    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }
}
