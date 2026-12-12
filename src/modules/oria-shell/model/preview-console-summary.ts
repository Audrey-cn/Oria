import {
  formatOriaCoreConsoleEntry,
  oriaCoreConsoleLevel,
  type OriaCorePreviewConsoleEntry,
} from '../hooks/useOriaCorePreviewConsole';

const SUMMARY_LIMIT = 12_000;

/** A small, error-only composer handoff; page output never grows the prompt without bound. */
export function buildOriaCoreConsoleErrorSummary(
  target: string,
  entries: OriaCorePreviewConsoleEntry[],
  source?: string
): string {
  const errors = entries
    .filter((entry) => oriaCoreConsoleLevel(entry.level) === 'error')
    .slice(-10);
  if (!errors.length) return '';
  const output = [
    'Please investigate and fix these preview console errors.',
    `Preview: ${target.slice(0, 1024)}`,
    '',
    ...errors.map((entry) =>
      formatOriaCoreConsoleEntry({
        ...entry,
        message: entry.message.slice(0, 800),
        sourceId: entry.sourceId.slice(0, 256),
      })
    ),
  ];
  if (source !== undefined) {
    const lines = source.split(/\r?\n/);
    const selected = new Set<number>();
    for (const error of errors) {
      if (error.line < 1 || error.line > lines.length) continue;
      for (
        let index = Math.max(0, error.line - 3);
        index < Math.min(lines.length, error.line + 2);
        index++
      )
        selected.add(index);
    }
    if (!selected.size)
      for (let index = 0; index < Math.min(lines.length, 8); index++) selected.add(index);
    const context = [...selected]
      .sort((a, b) => a - b)
      .map((index) => `${index + 1} | ${lines[index].slice(0, 500)}`)
      .join('\n')
      .slice(0, 2000);
    output.push('', 'HTML source context:', context);
  }
  return output.join('\n').slice(0, SUMMARY_LIMIT);
}
