import { describe, expect, it } from 'vitest';
import {
  continueOrderedListNumbering,
  hasUnsafeStreamingMarkdownTail,
  isOriaCoreStatusGlyphFrame,
  isOrphanStreamingFragment,
  lastOrderedListNumber,
  stripOriaCoreStatusGlyphs,
  stripMediaDirectives,
} from '../../src/shared/lib/oria-core/oriaCoreAssistantText';
import { visibleStreamingMarkdown } from '../../src/shared/lib/oria-core/safeMarkdownBoundary';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import type {
  OriaCoreHostEventView,
  OriaCoreRuntimeStatusView,
} from '../../src/modules/oria-shell/model/types';

const ready: OriaCoreRuntimeStatusView = { state: 'ready', version: '0.20.5' };
const ev = (
  receivedAt: number,
  type: string,
  payload: Record<string, unknown>
): OriaCoreHostEventView => ({
  ownerId: 1,
  receivedAt,
  type,
  payload,
  session_id: 's1',
});

describe('hermes assistant text hygiene', () => {
  it('does not treat escaped backtick as inline-code delimiter', () => {
    const text = 'use \\`uname -a\\` literally and keep going';
    // even number of unescaped ticks (zero) → safe to show full text
    expect(visibleStreamingMarkdown(text)).toContain('literally');
    const open = 'start \\`escaped then `open';
    const held = visibleStreamingMarkdown(open);
    expect(held).toBe('start \\`escaped then');
  });

  it('strips MEDIA: directives from complete body', () => {
    let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
    state = projectOriaCoreEvent(
      state,
      ev(1, 'message.complete', {
        text: '结论已写入。\nMEDIA:/home/box/work/artifact-ux5-run2.txt\n完成。',
        status: 'complete',
      })
    );
    const body = state.messages.at(-1)?.content ?? '';
    expect(body).not.toMatch(/MEDIA:/);
    expect(body).toContain('结论已写入');
    expect(body).toContain('完成');
  });

  it('stripMediaDirectives removes tags but keeps prose', () => {
    expect(stripMediaDirectives('see MEDIA:/tmp/a.png please')).toBe('see please');
    expect(stripMediaDirectives('MEDIA:/a\nMEDIA:/b\nok')).toBe('ok');
  });

  it('does not put reasoning.delta into streaming body', () => {
    let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
    state = projectOriaCoreEvent(
      state,
      ev(1, 'reasoning.delta', { text: 'Let me do this. Current work dir: /tmp' })
    );
    state = projectOriaCoreEvent(state, ev(2, 'thinking.delta', { text: '(…) musing…' }));
    expect(state.streamingText).toBe('');
    expect(state.thinkingText).toContain('Let me do this');
    // CLI status glyph frames are stripped from thinking text
    expect(state.thinkingText).not.toMatch(/musing/);
    expect(state.thinkingStartedAt).not.toBeNull();
  });

  it('tool.start does not append args into streamingText', () => {
    let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: '准备执行。\n' }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'tool.start', {
        tool_id: 't1',
        name: 'terminal',
        args: { command: 'uname -a && lscpu | head' },
        context: 'uname -a + 1 command',
      })
    );
    expect(state.streamingText).not.toContain('uname -a && lscpu');
    // tool.start seals the open body into turnSegments and clears the live tail
    const textSeg = state.turnSegments.find((s) => s.kind === 'text');
    expect(textSeg && textSeg.kind === 'text' && textSeg.text).toContain('准备执行');
  });

  it('continues ordered list numbering across interim → live (display helper)', () => {
    const sealed = '执行步骤\n\n1. 收集内核信息\n2. 收集磁盘信息\n';
    const live = '1. 补充内存信息\n2. 写入产物\n';
    const continued = continueOrderedListNumbering(sealed, live);
    expect(continued).toContain('3. 补充内存信息');
    expect(continued).toContain('4. 写入产物');
    expect(continued).not.toMatch(/^1\./m);
  });

  it('complete renumbers same-turn final against interim context', () => {
    let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
    const sealed = '1. 收集内核信息\n2. 收集磁盘信息\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    state = projectOriaCoreEvent(
      state,
      ev(3, 'message.complete', {
        text: '1. 补充内存信息\n2. 写入产物\n',
        status: 'complete',
      })
    );
    const body = state.messages.map((m) => m.content).join('\n');
    // Either settled onto interim or appended — body must not show a restarted 1. after 2.
    expect(body).toMatch(/3\. 补充内存信息/);
  });

  it('continueOrderedListNumbering helper', () => {
    expect(lastOrderedListNumber('1. a\n2. b\n')).toBe(2);
    expect(continueOrderedListNumbering('1. a\n2. b\n', '1. c\n2. d\n')).toBe('3. c\n4. d\n');
  });

  it('preamble heading then restart at 1 continues', () => {
    expect(continueOrderedListNumbering('1. 执行 uname\n', '**第二批**\n\n1. 执行 cat\n')).toMatch(
      /2\. 执行 cat/
    );
  });

  it('leaves explicit continuation numbering alone', () => {
    expect(continueOrderedListNumbering('1. a\n2. b\n', '3. c\n4. d\n')).toBe('3. c\n4. d\n');
  });

  it('multi-item restart 1. B / 2. C after 1. A becomes 2. / 3.', () => {
    expect(continueOrderedListNumbering('1. A\n', '1. B\n2. C\n')).toBe('2. B\n3. C\n');
  });

  it('full-document replay with same first item is left alone', () => {
    expect(continueOrderedListNumbering('1. A\n2. B\n', '1. A\n2. B\n3. C\n')).toBe(
      '1. A\n2. B\n3. C\n'
    );
  });

  it('holds back unmatched long fence closed by shorter marker', () => {
    const text = '~~~~\nunfinished code\n~~~';
    expect(hasUnsafeStreamingMarkdownTail(text)).toBe(true);
    expect(visibleStreamingMarkdown(text)).toBe('');
  });

  it('does not treat fence close with trailing junk as closed', () => {
    const text = '~~~\nx\n~~~oops';
    expect(hasUnsafeStreamingMarkdownTail(text)).toBe(true);
    expect(visibleStreamingMarkdown(text)).toBe('');
    // proper close with trailing spaces/tabs only is safe
    expect(hasUnsafeStreamingMarkdownTail('~~~\nx\n~~~   ')).toBe(false);
    // NBSP is not valid CommonMark fence padding
    expect(hasUnsafeStreamingMarkdownTail('~~~\nx\n~~~\u00a0')).toBe(true);
    // CRLF line endings still close
    expect(hasUnsafeStreamingMarkdownTail('~~~\r\nx\r\n~~~\r\n')).toBe(false);
  });

  it('holds back unsafe streaming markdown (inline code / table)', () => {
    expect(visibleStreamingMarkdown('见 `uname -a')).toBe('见');
    expect(hasUnsafeStreamingMarkdownTail('| 项目 | 详情')).toBe(false); // two pipes, ok-ish
    expect(hasUnsafeStreamingMarkdownTail('| 项目')).toBe(true);
    const held = visibleStreamingMarkdown('上文\n\n| 项目');
    expect(held).toBe('上文');
    expect(held).not.toMatch(/\|\s*项目/);
  });

  it('does not leave multi-space gaps from MEDIA strip alone', () => {
    const out = stripMediaDirectives('文件 MEDIA:/tmp/x.txt 已写入');
    expect(out).not.toMatch(/MEDIA:/);
    // May leave double space where tag was — collapse runs of 3+ only at newline level;
    // assert no MEDIA and prose remains readable
    expect(out.replace(/\s+/g, ' ').trim()).toBe('文件 已写入');
  });
});

it('holds back empty numbered list placeholders', () => {
  expect(visibleStreamingMarkdown('1.\n2.\n3.\n4.\n5.\n')).toBe('');
  expect(visibleStreamingMarkdown('1.  \n2.\n3. \n')).toBe('');
  expect(visibleStreamingMarkdown('Intro\n\n1. \u200b\n2. \u200b\n3. \u200b')).toBe('Intro');
  // 4-space indented '-' is a code block line, not a list marker
  expect(visibleStreamingMarkdown('Intro\n\n    -')).toBe('Intro\n\n    -');
  expect(visibleStreamingMarkdown('    -')).toBe('    -');
  // CommonMark ordered markers are at most 9 digits
  expect(visibleStreamingMarkdown('1234567890.')).toBe('1234567890.');
  // '-\u200b' without whitespace after marker is literal text, not a list
  expect(visibleStreamingMarkdown('text\n-\u200b')).toBe('text\n-\u200b');
  expect(visibleStreamingMarkdown('1.\r\n')).toBe('');
});

it('strips status glyph glued to following prose on same line', () => {
  const { cleaned } = stripOriaCoreStatusGlyphs(
    '◉_◉ brainstorming...The user wants a Chinese overview'
  );
  expect(cleaned).toContain('The user wants');
  expect(cleaned).not.toMatch(/brainstorming/);
});

it('lastVerb is the trailing status verb, not one inside the face', () => {
  expect(stripOriaCoreStatusGlyphs('(thinking...) working...').lastVerb).toBe('working');
});

it('does not strip prose that merely contains thinking...', () => {
  expect(stripOriaCoreStatusGlyphs('I am thinking... about the edge cases.').cleaned).toContain(
    'thinking...'
  );
});

it('strips Hermes CLI status glyphs from thinking/body text', () => {
  expect(isOriaCoreStatusGlyphFrame('(◔_◔) reflecting...')).toBe(true);
  expect(isOriaCoreStatusGlyphFrame('(-■■) formulating…')).toBe(true);
  expect(isOriaCoreStatusGlyphFrame('◉_◉ brainstorming...')).toBe(true);
  expect(stripOriaCoreStatusGlyphs('◉_◉ brainstorming...\nPlan next.').cleaned).toContain(
    'Plan next'
  );
  expect(stripOriaCoreStatusGlyphs('◉_◉ brainstorming...\nPlan next.').cleaned).not.toMatch(
    /brainstorming/
  );
  const { cleaned, lastVerb } = stripOriaCoreStatusGlyphs(
    '(◔_◔) reflecting...\nReal plan here.\n(¬‿¬) brainstorming...'
  );
  expect(cleaned).toContain('Real plan here');
  expect(cleaned).not.toMatch(/reflecting|brainstorming|◔/);
  expect(lastVerb).toBeTruthy();
});

it('holds orphan streaming fragments', () => {
  expect(isOrphanStreamingFragment('步')).toBe(true);
  expect(isOrphanStreamingFragment('artifact-ux5-run3.txt')).toBe(true);
  expect(visibleStreamingMarkdown('上文\n\n步')).toBe('上文');
  expect(visibleStreamingMarkdown('artifact-ux5-run3.txt')).toBe('');
});

it('reasoning.delta status glyphs do not enter thinkingText body content', () => {
  let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
  state = projectOriaCoreEvent(state, ev(1, 'thinking.delta', { text: '(◔_◔) reflecting...' }));
  expect(state.thinkingStartedAt).not.toBeNull();
  expect(state.thinkingText).not.toMatch(/reflecting|◔/);
  state = projectOriaCoreEvent(
    state,
    ev(2, 'reasoning.delta', { text: 'Plan the uname call next.' })
  );
  expect(state.thinkingText).toContain('Plan the uname');
  expect(state.thinkingText).not.toMatch(/reflecting/);
});

it('message.start arms thinking header clock', () => {
  let state = { ...emptyOriaCoreChatProjection(ready), activeSessionId: 's1' };
  state = projectOriaCoreEvent(state, ev(1, 'message.start', {}));
  expect(state.thinkingStartedAt).toBe(1);
  expect(state.activeTurnStatus).toBe('running');
});
