import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatThinkingElapsed,
  ThinkingBlock,
} from '../../src/modules/chat-shell/components/ThinkingBlock';

const mounted: RenderedTree[] = [];

afterEach(() => {
  for (const renderer of mounted) act(() => renderer.unmount());
  mounted.length = 0;
});

function renderBlock(props: {
  text: string;
  isThinking: boolean;
  elapsedMs?: number;
  startedAt?: number | null;
  language: 'zh' | 'en';
}): { renderer: RenderedTree; serialized: string } {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(<ThinkingBlock {...props} />);
  });
  mounted.push(renderer!);
  return { renderer: renderer!, serialized: JSON.stringify(renderer!.toJSON()) };
}

describe('ThinkingBlock', () => {
  it('running zh: 思考中… timer, expandable when content', () => {
    const { renderer, serialized } = renderBlock({
      text: 'let me think about steps',
      isThinking: true,
      startedAt: Date.now() - 5000,
      language: 'zh',
    });
    expect(serialized).toContain('"data-thinking-status":"running"');
    expect(serialized).toContain('"data-thinking-block"');
    expect(serialized).toContain('思考中');
    expect(serialized).toContain('data-thinking-label');
    // Thinking body must NOT use stream-fade (opacity:0) animation
    expect(serialized).not.toContain('data-markdown-animated');
    expect(serialized).toContain('let me think');
    expect(serialized).toContain('border');
    // Running with content: body open by default
    expect(serialized).toContain('grid-rows-[1fr]');
    const buttons = renderer.root.findAllByType('button');
    expect(buttons.length).toBeGreaterThanOrEqual(1);
    expect(buttons[0].props['aria-expanded']).toBe(true);
  });

  it('running empty: header only (no blank gap), no body', () => {
    const { serialized } = renderBlock({
      text: '',
      isThinking: true,
      startedAt: Date.now(),
      language: 'zh',
    });
    expect(serialized).toContain('思考中');
    expect(serialized).toContain('"data-thinking-status":"running"');
    expect(serialized).toContain('grid-rows-[0fr]');
  });

  it('complete: muted borderless summary, with a left guide after expansion', () => {
    const { renderer, serialized } = renderBlock({
      text: 'reasoned text here',
      isThinking: false,
      elapsedMs: 90000,
      language: 'zh',
    });
    expect(serialized).toContain('已思考 1 分 30 秒');
    expect(serialized).toContain('grid-rows-[0fr]');
    expect(serialized).toContain('"data-thinking-status":"complete"');
    const root = renderer.root.findByProps({ 'data-thinking-block': true });
    expect(root.props.className).not.toMatch(/(?:^|\s)(?:border|ring-1|shadow-sm)(?:\s|$)/);
    const button = renderer.root.findAllByType('button')[0];
    expect(button.props['aria-expanded']).toBe(false);
    expect(button.props.className).toContain('hover:bg-control');
    act(() => {
      button.props.onClick();
    });
    const expanded = JSON.stringify(renderer.toJSON());
    expect(expanded).toContain('grid-rows-[1fr]');
    expect(renderer.root.findByProps({ 'data-thinking-guide': true }).props.className).toContain(
      'border-l'
    );
    expect(renderer.root.findAllByType('button')[0].props['aria-expanded']).toBe(true);
  });

  it('places the chevron left of the label and rotates it when expanded', () => {
    const { renderer } = renderBlock({
      text: 'reasoned text here',
      isThinking: false,
      elapsedMs: 40000,
      language: 'zh',
    });
    const button = renderer.root.findAllByType('button')[0];
    const [chevron, label] = button.children as HostNode[];
    expect(chevron.children[0]).toBe('›');
    expect(label.props['data-thinking-label']).toBe(true);
    expect(chevron.props.className).not.toContain('rotate-90');
    act(() => {
      button.props.onClick();
    });
    const [expandedChevron] = renderer.root.findAllByType('button')[0].children as HostNode[];
    expect(expandedChevron.props.className).toContain('rotate-90');
  });

  it('omits the chevron when there is no thinking content', () => {
    const { renderer } = renderBlock({
      text: '',
      isThinking: true,
      startedAt: Date.now(),
      language: 'zh',
    });
    const button = renderer.root.findAllByType('button')[0];
    const children = button.children as HostNode[];
    expect(children.some((child) => child.children[0] === '›')).toBe(false);
    expect(button.findByProps({ 'data-thinking-label': true })).toBeTruthy();
  });

  it('running en label Thinking…', () => {
    const { serialized } = renderBlock({
      text: 't',
      isThinking: true,
      language: 'en',
      startedAt: Date.now(),
    });
    expect(serialized).toContain('Thinking');
  });
});

describe('formatThinkingElapsed', () => {
  it('clamps sub-second to 1 second', () => {
    expect(formatThinkingElapsed(400, true)).toBe('1 秒');
    expect(formatThinkingElapsed(400, false)).toBe('1s');
  });

  it('formats seconds under a minute', () => {
    expect(formatThinkingElapsed(5500, true)).toBe('6 秒');
    expect(formatThinkingElapsed(5500, false)).toBe('6s');
  });

  it('formats minutes and remainder', () => {
    expect(formatThinkingElapsed(61000, true)).toBe('1 分 1 秒');
    expect(formatThinkingElapsed(61000, false)).toBe('1m 1s');
  });

  it('no stream-fade on list-heavy thinking text (run4 blank prose root cause)', () => {
    const text = [
      'The user wants a Chinese overview.',
      '',
      '1. uname -a',
      '2. df -h',
      '',
      'I will run these commands next.',
    ].join('\n');
    const { serialized } = renderBlock({
      text,
      isThinking: true,
      startedAt: 1_000,
      language: 'zh',
    });
    expect(serialized).not.toContain('data-markdown-animated');
    expect(serialized).not.toContain('stream-fade');
    expect(serialized).toContain('The user wants');
    expect(serialized).toContain('uname -a');
    expect(serialized).toContain('"data-thinking-raw-len":70');
  });
});
