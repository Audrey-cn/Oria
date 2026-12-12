import type { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import {
  makeTerminalReader,
  readActiveTerminal,
  registerTerminalReader,
  setActiveTerminalReader,
  type TerminalReadResult,
} from '../../src/widgets/terminal/model/terminal-buffer-reader';

function result(text: string): TerminalReadResult {
  return {
    total_lines: 1,
    start: 0,
    end: 1,
    viewport_rows: 1,
    cursor_row: 0,
    text,
  };
}

function fakeTerminal(
  lines: string[],
  { rows = 4, baseY = 0, cursorY = 0, viewportY = 0 } = {}
): Terminal {
  return {
    rows,
    buffer: {
      active: {
        length: lines.length,
        baseY,
        cursorY,
        viewportY,
        getLine(index: number) {
          const text = lines[index];
          return text === undefined
            ? undefined
            : {
                translateToString(trimRight?: boolean) {
                  return trimRight ? text.replace(/\s+$/u, '') : text;
                },
              };
        },
      },
    },
  } as unknown as Terminal;
}

describe('session-scoped terminal readers', () => {
  it('keeps identical terminal IDs isolated and follows each scope active tab', () => {
    registerTerminalReader('scope-a', 'terminal-1', () => result('scope-a one'));
    registerTerminalReader('scope-a', 'terminal-2', () => result('scope-a two'));
    registerTerminalReader('scope-b', 'terminal-1', () => result('scope-b one'));

    setActiveTerminalReader('scope-a', 'terminal-1');
    setActiveTerminalReader('scope-b', 'terminal-1');
    expect(readActiveTerminal('scope-a')).toMatchObject({ text: 'scope-a one' });
    expect(readActiveTerminal('scope-b')).toMatchObject({ text: 'scope-b one' });

    setActiveTerminalReader('scope-a', 'terminal-2');
    expect(readActiveTerminal('scope-a')).toMatchObject({ text: 'scope-a two' });
    expect(readActiveTerminal('scope-b')).toMatchObject({ text: 'scope-b one' });
  });

  it('does not let stale cleanup remove a replacement or clear a newer active terminal', () => {
    const unregisterOld = registerTerminalReader('scope-replacement', 'old', () => result('old'));
    setActiveTerminalReader('scope-replacement', 'old');
    const unregisterReplacement = registerTerminalReader('scope-replacement', 'old', () =>
      result('replacement')
    );
    setActiveTerminalReader('scope-replacement', 'new');
    registerTerminalReader('scope-replacement', 'new', () => result('new active'));

    unregisterOld();
    expect(readActiveTerminal('scope-replacement')).toMatchObject({ text: 'new active' });

    setActiveTerminalReader('scope-replacement', 'old');
    expect(readActiveTerminal('scope-replacement')).toMatchObject({ text: 'replacement' });
    unregisterReplacement();
    expect(readActiveTerminal('scope-replacement')).toBeNull();
  });

  it('keeps a replacement active claim when the old same-terminal claim releases', () => {
    registerTerminalReader('scope-active-replacement', 'terminal-1', () => result('old reader'));
    const releaseOld = setActiveTerminalReader('scope-active-replacement', 'terminal-1');
    registerTerminalReader('scope-active-replacement', 'terminal-1', () =>
      result('replacement reader')
    );
    setActiveTerminalReader('scope-active-replacement', 'terminal-1');

    releaseOld();

    expect(readActiveTerminal('scope-active-replacement')).toMatchObject({
      text: 'replacement reader',
    });
  });
});

describe('xterm buffer serialization', () => {
  it('removes only trailing empty lines while preserving Unicode and wide characters', () => {
    const reader = makeTerminalReader(
      fakeTerminal(['plain  ', '', '猫和😀  ', '', '   '], {
        rows: 6,
        baseY: 12,
        cursorY: 3,
        viewportY: 9,
      })
    );

    expect(reader({})).toEqual({
      total_lines: 3,
      start: 0,
      end: 3,
      viewport_rows: 6,
      cursor_row: 15,
      text: 'plain\n\n猫和😀',
    });
  });

  it('floors paging values and clamps a page to the serialized buffer', () => {
    const reader = makeTerminalReader(fakeTerminal(['zero', 'one', 'two', 'three']));

    expect(reader({ start: 1.9, count: 1.8 })).toEqual({
      total_lines: 4,
      start: 1,
      end: 2,
      viewport_rows: 4,
      cursor_row: 0,
      text: 'one',
    });
    expect(reader({ start: -4.2, count: -1.2 })).toEqual({
      total_lines: 4,
      start: 0,
      end: 0,
      viewport_rows: 4,
      cursor_row: 0,
      text: '',
    });
    expect(reader({ start: 99, count: 2 })).toEqual({
      total_lines: 4,
      start: 4,
      end: 4,
      viewport_rows: 4,
      cursor_row: 0,
      text: '',
    });
  });
});
