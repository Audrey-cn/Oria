import type { Terminal } from '@xterm/xterm';

export interface TerminalReadOptions {
  start?: number;
  count?: number;
}

export interface TerminalReadResult {
  total_lines: number;
  start: number;
  end: number;
  viewport_rows: number;
  cursor_row: number;
  text: string;
}

type Reader = ((options: TerminalReadOptions) => TerminalReadResult) & {
  getSelection?: () => string;
};

const readers = new Map<string, Map<string, Reader>>();
const activeReaderIds = new Map<string, string>();
const activeReaderClaims = new Map<string, symbol>();

export function registerTerminalReader(
  scopeId: string,
  terminalId: string,
  reader: Reader
): () => void {
  let scopedReaders = readers.get(scopeId);
  if (!scopedReaders) {
    scopedReaders = new Map();
    readers.set(scopeId, scopedReaders);
  }
  scopedReaders.set(terminalId, reader);

  return () => {
    const currentReaders = readers.get(scopeId);
    if (!currentReaders || currentReaders.get(terminalId) !== reader) return;

    currentReaders.delete(terminalId);
    if (currentReaders.size === 0) readers.delete(scopeId);
    clearActiveTerminalReader(scopeId, terminalId);
  };
}

export function setActiveTerminalReader(scopeId: string, terminalId: string | null): () => void {
  if (terminalId === null) {
    activeReaderIds.delete(scopeId);
    activeReaderClaims.delete(scopeId);
    return () => undefined;
  }

  const claim = Symbol();
  activeReaderIds.set(scopeId, terminalId);
  activeReaderClaims.set(scopeId, claim);
  return () => {
    if (activeReaderClaims.get(scopeId) !== claim) return;
    activeReaderIds.delete(scopeId);
    activeReaderClaims.delete(scopeId);
  };
}

function clearActiveTerminalReader(scopeId: string, terminalId: string): void {
  if (activeReaderIds.get(scopeId) !== terminalId) return;
  activeReaderIds.delete(scopeId);
  activeReaderClaims.delete(scopeId);
}

export function readActiveTerminal(
  scopeId: string,
  options: TerminalReadOptions = {}
): TerminalReadResult | null {
  const terminalId = activeReaderIds.get(scopeId);
  if (!terminalId) return null;
  return readers.get(scopeId)?.get(terminalId)?.(options) ?? null;
}

/** Read an explicit terminal, never another terminal that became active meanwhile. */
export function readTerminal(
  scopeId: string,
  terminalId: string,
  options: TerminalReadOptions = {}
): TerminalReadResult | null {
  return readers.get(scopeId)?.get(terminalId)?.(options) ?? null;
}

export function readTerminalSelection(scopeId: string, terminalId: string): string {
  return readers.get(scopeId)?.get(terminalId)?.getSelection?.() ?? '';
}

function pageStart(value: number | undefined, totalLines: number): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(totalLines, Math.max(0, Math.floor(value)));
}

function pageCount(value: number | undefined, start: number, totalLines: number): number {
  if (value === undefined) return totalLines - start;
  if (!Number.isFinite(value)) return 0;
  return Math.min(totalLines - start, Math.max(0, Math.floor(value)));
}

export function makeTerminalReader(terminal: Terminal): Reader {
  const reader: Reader = (options) => {
    const buffer = terminal.buffer.active;
    const lines: string[] = [];
    for (let index = 0; index < buffer.length; index += 1) {
      lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
    }
    while (lines.at(-1) === '') lines.pop();

    const total_lines = lines.length;
    const start = pageStart(options.start, total_lines);
    const end = start + pageCount(options.count, start, total_lines);

    return {
      total_lines,
      start,
      end,
      viewport_rows: terminal.rows,
      cursor_row: buffer.baseY + buffer.cursorY,
      text: lines.slice(start, end).join('\n'),
    };
  };
  reader.getSelection = () => terminal.getSelection();
  return reader;
}
