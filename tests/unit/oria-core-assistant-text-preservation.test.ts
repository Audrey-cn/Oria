import { describe, expect, it } from 'vitest';
import {
  stripMediaDirectives,
  stripOriaCoreStatusGlyphs,
} from '../../src/shared/lib/oria-core/oriaCoreAssistantText';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';

describe('assistant Markdown preservation', () => {
  it('preserves source and the final text segment through message.complete', () => {
    const sample = [
      'Result  ',
      '  - nested  item',
      '',
      '',
      '```python',
      'def f():',
      '    if True:',
      '        return "a  b"',
      '',
      '',
      'MEDIA:/tmp/example.png',
      '◉_◉ brainstorming...',
      '```',
      'Example `MEDIA:/tmp/demo.png`  and  `(◔_◔) reflecting...`',
    ].join('\n');
    const initial = emptyOriaCoreChatProjection({ state: 'ready', version: '0.20.5' });
    const state = projectOriaCoreEvent(
      { ...initial, activeSessionId: 's1' },
      {
        ownerId: 1,
        receivedAt: 1,
        session_id: 's1',
        type: 'message.complete',
        payload: {
          text: '(◔_◔) reflecting...\nMEDIA:/tmp/real.png\n' + sample,
          status: 'complete',
        },
      }
    );
    expect(state.messages.at(-1)?.content).toBe(sample);
    expect(state.messages.at(-1)?.turnSegments?.at(-1)).toMatchObject({
      kind: 'text',
      text: sample,
    });
  });

  it('keeps whitespace and prose unchanged even when there is no protocol marker', () => {
    const text = '  - working...\nStill thinking...\n\tcode  here\n\n\n  Next  line  \n';
    expect(stripOriaCoreStatusGlyphs(text)).toEqual({ cleaned: text, lastVerb: null });
  });

  it('handles a real CLI face containing a backtick without opening a code span', () => {
    const text = '(´･_･`) thinking...\nMEDIA:/tmp/real\n`◉_◉` thinking...';
    expect(stripOriaCoreStatusGlyphs(stripMediaDirectives(text))).toEqual({
      cleaned: '`◉_◉` thinking...',
      lastVerb: 'thinking',
    });
  });

  it('recognizes indented, quoted, long, CRLF and unfinished code examples', () => {
    const example = [
      '    MEDIA:/tmp/code',
      '\t◉_◉ brainstorming...',
      '> MEDIA:/tmp/quoted',
      '  ~~~~text',
      '~~~',
      'MEDIA:/tmp/inner',
      '(◔_◔) reflecting...',
      '  ~~~~~  ',
    ].join('\r\n');
    const unfinished = '```\r\nMEDIA:/tmp/unfinished\r\n◉_◉ brainstorming...';
    const text = example + '\r\nMEDIA:/tmp/remove\r\n(¬‿¬) musing...\r\n' + unfinished;
    expect(stripOriaCoreStatusGlyphs(stripMediaDirectives(text))).toEqual({
      cleaned: example + '\r\n' + unfinished,
      lastVerb: 'musing',
    });
  });

  it('strips only real directives alongside literal code and hard breaks', () => {
    const example = '  See  ``a ` MEDIA:/tmp/a`` and `MEDIA:/tmp/b`';
    expect(stripMediaDirectives(example + ' MEDIA:"/tmp/a b.png" here  \n\n\nDone')).toBe(
      example + ' here  \n\n\nDone'
    );
    expect(stripMediaDirectives('MEDIA:\ncontinued  here')).toBe('MEDIA:\ncontinued  here');
    expect(stripMediaDirectives('\\`escaped MEDIA:/tmp/remove here')).toBe('\\`escaped here');
    expect(stripMediaDirectives('  `line\nMEDIA:/tmp/demo\nend` MEDIA:/tmp/real')).toBe(
      '  `line\nMEDIA:/tmp/demo\nend`'
    );
  });
});

it('preserves a whole status-looking delta inside code when completion omits its text', () => {
  const chunks = ['```text\n', '◉_◉ brainstorming...', '\nMEDIA:/tmp/a', '\n```'];
  let state = emptyOriaCoreChatProjection({ state: 'ready', version: '0.20.5' });
  state = { ...state, activeSessionId: 's1' };
  for (const [i, text] of chunks.entries()) {
    state = projectOriaCoreEvent(state, {
      ownerId: 1,
      receivedAt: i + 1,
      session_id: 's1',
      type: 'message.delta',
      payload: { text },
    });
  }
  expect(state.streamingText).toBe(chunks.join(''));
  state = projectOriaCoreEvent(state, {
    ownerId: 1,
    receivedAt: 10,
    session_id: 's1',
    type: 'message.complete',
    payload: { status: 'complete' },
  });
  expect(state.messages.at(-1)?.content).toBe(chunks.join(''));
});
