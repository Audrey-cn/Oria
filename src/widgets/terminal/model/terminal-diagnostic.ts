import { readTerminal, readTerminalSelection } from './terminal-buffer-reader';

export const TERMINAL_DIAGNOSTIC_MAX_LINES = 100;
export const TERMINAL_DIAGNOSTIC_MAX_CHARS = 12000;

function plainTerminalText(text: string): string {
  // Strip common ANSI CSI/OSC controls from retained output used before xterm mounts.
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
  );
}

export function detectLatestTerminalError(
  text: string
): { file?: string; line?: number; headline: string } | null {
  const lines = plainTerminalText(text).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const headline = lines[i].trim();
    const location = headline.match(/(?:^|\s)((?:[A-Za-z]:)?[^\s:]+\.[\w]+):(\d+)(?::\d+)?/);
    const python = headline.match(/File ["']([^"']+)["'], line (\d+)/);
    if (
      location ||
      python ||
      /\b(?:TS\d+:|TypeError:|ReferenceError:|SyntaxError:|AssertionError:|FAIL\s|error\[E[^\]]+\])/.test(
        headline
      )
    ) {
      const match = location ?? python;
      return {
        ...(match ? { file: match[1], line: Number(match[2]) } : {}),
        headline: headline.slice(0, 96),
      };
    }
  }
  return null;
}

function boundedText(text: string, fromEnd: boolean): string {
  const plain = plainTerminalText(text).trim();
  const lines = plain.split('\n');
  const limited = (
    fromEnd
      ? lines.slice(-TERMINAL_DIAGNOSTIC_MAX_LINES)
      : lines.slice(0, TERMINAL_DIAGNOSTIC_MAX_LINES)
  ).join('\n');
  return fromEnd
    ? limited.slice(-TERMINAL_DIAGNOSTIC_MAX_CHARS)
    : limited.slice(0, TERMINAL_DIAGNOSTIC_MAX_CHARS);
}

export function captureTerminalDiagnostic({
  sessionId,
  terminalId,
  fallbackText = '',
  language,
}: {
  sessionId: string;
  terminalId: string;
  fallbackText?: string;
  language: 'zh' | 'en';
}): string | null {
  let selection = '';
  let tail = '';
  try {
    selection = readTerminalSelection(sessionId, terminalId);
  } catch {
    /* Disposed reader. */
  }
  if (!selection.trim()) {
    try {
      const metadata = readTerminal(sessionId, terminalId, { count: 0 });
      if (metadata) {
        tail =
          readTerminal(sessionId, terminalId, {
            start: Math.max(0, metadata.total_lines - TERMINAL_DIAGNOSTIC_MAX_LINES),
            count: TERMINAL_DIAGNOSTIC_MAX_LINES,
          })?.text ?? '';
      }
    } catch {
      /* Retained output remains usable if xterm was disposed. */
    }
  }
  const selected = Boolean(selection.trim());
  const text = boundedText(selected ? selection : tail.trim() ? tail : fallbackText, !selected);
  if (!text) return null;
  const fence = '`'.repeat(
    Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1))
  );
  const title =
    language === 'zh'
      ? `请帮我诊断以下终端${selected ? '选中文本' : '最近输出'}：`
      : `Please help diagnose this terminal ${selected ? 'selection' : 'recent output'}:`;
  return `${title}\n\n${fence}text\n${text}\n${fence}`;
}
