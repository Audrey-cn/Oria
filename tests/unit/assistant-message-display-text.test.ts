import { describe, expect, it } from 'vitest';
import { assistantMessageDisplayText } from '../../src/shared/utils';

describe('assistantMessageDisplayText', () => {
  it.each(['think', 'thinking', 'reasoning', 'REASONING_SCRATCHPAD', 'tool_call', 'tool_response'])(
    'removes the %s envelope without disturbing adjacent prose',
    (tag) => {
      expect(assistantMessageDisplayText(`Before<${tag}>Private\ncontent</${tag}> after`)).toBe(
        'Before after'
      );
    }
  );

  it('strips standalone delivery, convergence, and silence lines', () => {
    expect(
      assistantMessageDisplayText(
        'MEDIA:"/tmp/image path.png"\r\nAnswer\r\nORIA_GROUP_PROGRESS {"tools":[]}\r\n[SILENT]\r\nNO_REPLY'
      )
    ).toBe('Answer');
    expect(assistantMessageDisplayText('The NO_REPLY keyword is documented.')).toBe(
      'The NO_REPLY keyword is documented.'
    );
  });

  it('protects ordinary and unclosed fences when rendering compact previews', () => {
    const example =
      '````xml\n<thinking>Example</thinking>\n```\nNO_REPLY\nMEDIA:/tmp/example.png\n````';
    const unclosed = '~~~xml\n<tool_response>Example</tool_response>';
    const text = `  ${example}\n\n${unclosed}`;
    expect(assistantMessageDisplayText(text, { compactCards: true })).toBe(text);
  });

  it('compacts reserved cards and preview directives only when requested', () => {
    const card = '```newcc-group-draft\n{"draft":true}\n```';
    const proposal = '```oria-proposal\n{"proposal":true}\n```';
    const preview = '::preview{file="/repo/draft with } bracket.html"}';
    const text = [card, proposal, preview].join('\n\n');
    expect(assistantMessageDisplayText(text)).toBe(text);
    expect(assistantMessageDisplayText(text, { compactCards: true, language: 'zh' })).toBe(
      '[交互卡片]\n\n[方案卡片]\n\n[交互卡片]'
    );
  });
});
