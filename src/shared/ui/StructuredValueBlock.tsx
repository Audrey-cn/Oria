import { memo } from 'react';
import { safeStringify } from '../utils';

interface StructuredValueBlockProps {
  label?: string;
  value: unknown;
  className?: string;
  maxRows?: number;
  blockDataAttribute?: string;
  gridDataAttribute?: string;
}

const keyOrder = [
  'command',
  'path',
  'filePath',
  'relativePath',
  'rootPath',
  'project',
  'workspace',
  'cwd',
  'url',
  'query',
  'pattern',
  'content',
  'text',
  'message',
  'reason',
  'risk',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function compactValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
  return safeStringify(value) || String(value);
}

function keyLabel(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function sortedEntries(record: Record<string, unknown>, maxRows: number) {
  const rank = (key: string) => {
    const index = keyOrder.indexOf(key);
    return index === -1 ? keyOrder.length : index;
  };

  return Object.entries(record)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right))
    .slice(0, maxRows);
}

function attr(name?: string) {
  return name ? { [name]: 'true' } : {};
}

function StructuredValueBlockComponent({
  label,
  value,
  className = '',
  maxRows = 10,
  blockDataAttribute,
  gridDataAttribute,
}: StructuredValueBlockProps) {
  if (!value) return null;

  const record = isRecord(value) ? value : undefined;
  const rows = record ? sortedEntries(record, maxRows) : [];

  return (
    <div
      {...attr(blockDataAttribute)}
      className={`rounded-lg border border-transparent bg-[hsl(var(--z6)/0.045)] px-2.5 py-2 ${className}`}
    >
      {label && (
        <div className="mb-1 text-[10px] font-medium uppercase tracking-normal text-text-500">
          {label}
        </div>
      )}
      {record ? (
        <div {...attr(gridDataAttribute)} className="grid gap-1">
          {rows.length > 0 ? (
            rows.map(([key, rowValue]) => (
              <div
                key={key}
                className="grid grid-cols-[86px_minmax(0,1fr)] items-start gap-2 rounded-md bg-[hsl(var(--z6)/0.035)] px-2 py-1"
              >
                <span className="truncate text-[10px] font-medium text-text-500">
                  {keyLabel(key)}
                </span>
                <span className="min-w-0 break-words font-mono text-[11px] leading-5 text-text-300">
                  {compactValue(rowValue)}
                </span>
              </div>
            ))
          ) : (
            <span className="text-[11px] text-text-500">{safeStringify(value)}</span>
          )}
        </div>
      ) : (
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-text-300">
          {compactValue(value)}
        </pre>
      )}
    </div>
  );
}

export const StructuredValueBlock = memo(StructuredValueBlockComponent);
