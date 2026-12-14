import { describe, expect, it } from 'vitest';
import {
  extractUserMessageDisplay,
  parseMaterialHandoffMessage,
  userMessageDisplayText,
} from '../../src/shared/utils';

describe('userMessageDisplayText', () => {
  it('keeps authored formatting and neighboring text around multiple internal blocks', () => {
    const input =
      '  first\n    line\n\n<oria-bot-delegation-context>\nprivate\n</oria-bot-delegation-context>\n\nsecond<oria-bot-delegation-context>private again</oria-bot-delegation-context> tail  ';
    expect(userMessageDisplayText(input)).toBe('  first\n    line\n\nsecond tail  ');
    expect(input).toContain('private again');
  });

  it('hides Oria delegation context in complete and clipped history', () => {
    expect(
      userMessageDisplayText(
        'Request\n\n<oria-bot-delegation-context>private</oria-bot-delegation-context>'
      )
    ).toBe('Request');
    expect(userMessageDisplayText('Request\n\n<oria-bot-delegation-con…')).toBe('Request');
  });

  it('preserves ordinary messages byte for byte', () => {
    expect(userMessageDisplayText('  **literal**\r\n    indented  ')).toBe(
      '  **literal**\r\n    indented  '
    );
    expect(userMessageDisplayText('Explain <context>authored</context>')).toBe(
      'Explain <context>authored</context>'
    );
  });

  it('hides complete reminder and Hermes context blocks without changing surrounding authored text', () => {
    const input =
      '  First\n\n<system-reminder>private reminder\nsecond line</system-reminder>\n\nSecond<hermes-system-context>private Hermes context</hermes-system-context> tail  ';
    expect(userMessageDisplayText(input)).toBe('  First\n\nSecond tail  ');
    expect(input).toContain('private Hermes context');
  });

  it('preserves incomplete reminder and Hermes markers and unrelated authored tags', () => {
    for (const input of [
      'Explain <system-reminder>unfinished example',
      'Explain <hermes-system-context>unfinished example',
      '<system>authored</system>',
    ]) {
      expect(userMessageDisplayText(input)).toBe(input);
    }
  });

  it('hides an internal block whose closing tag was cut off in a history preview', () => {
    expect(userMessageDisplayText('Request <oria-bot-delegation-context> internal routing…')).toBe(
      'Request '
    );
    expect(
      userMessageDisplayText('<oria-bot-delegation-context> internal routing…', '(no content)')
    ).toBe('(no content)');
  });

  it('hides an incomplete opening marker at the end of a truncated history preview', () => {
    expect(userMessageDisplayText('Request <oria-bot-delegation-con…')).toBe('Request ');
    expect(userMessageDisplayText('<oria-bot-delegation…', '(no content)')).toBe('(no content)');
    expect(userMessageDisplayText('Compare x < y…')).toBe('Compare x < y…');
    for (const suffix of ['<', '<n', '<new', '<oria-bot-other…']) {
      expect(userMessageDisplayText(`Authored ${suffix}`)).toBe(`Authored ${suffix}`);
    }
  });

  it('uses a fallback when block removal leaves only whitespace, including CRLF separators', () => {
    expect(
      userMessageDisplayText(
        '\r\n\r\n<oria-bot-delegation-context>\r\nsecret\r\n</oria-bot-delegation-context>\r\n',
        'empty'
      )
    ).toBe('empty');
    expect(
      userMessageDisplayText('<oria-bot-delegation-context></oria-bot-delegation-context>')
    ).toBe('');
  });

  it('extracts image names and replaces the synthetic screenshot prompt with a localized summary', () => {
    const image =
      'What do you see in this image?\r\n\r\n[Image attached at: C:\\cache\\images\\oria-1.png]\r\n[screenshot detail=high]';
    expect(extractUserMessageDisplay(image, 'empty', 'en')).toEqual({
      text: '',
      attachments: ['Screenshot'],
    });
    expect(userMessageDisplayText(image, 'empty')).toBe('📎 屏幕截图');
    expect(userMessageDisplayText('What do you see in this image?')).toBe(
      'What do you see in this image?'
    );
    expect(userMessageDisplayText('[Image no longer retained]', '', 'en')).toBe('📎 Screenshot');
  });

  it('strips injected references while keeping authored project image references and Markdown', () => {
    const prompt = '  **Keep this**\r\n    exact indentation  ';
    expect(
      extractUserMessageDisplay(
        `${prompt}\r\n@image:\`/cache/images/photo 1.png\`\r\n[screenshot]`,
        '',
        'en'
      )
    ).toEqual({
      text: prompt,
      attachments: ['photo 1.png'],
    });
    expect(userMessageDisplayText(`${prompt}\n@image:./docs/example.png`)).toBe(
      `${prompt}\n@image:./docs/example.png`
    );
    expect(userMessageDisplayText('See @image:./docs/example.png.\n[screenshot]')).toBe(
      'See @image:./docs/example.png.'
    );
    expect(
      extractUserMessageDisplay('@image:"/cache/documents/diagram.png"\nLook at this')
    ).toEqual({
      text: 'Look at this',
      attachments: ['diagram.png'],
    });
    expect(extractUserMessageDisplay('Look\n@image:/tmp/capture.png\n[screenshot]')).toEqual({
      text: 'Look',
      attachments: ['capture.png'],
    });
    expect(extractUserMessageDisplay('@image:/tmp/capture.png\n[screenshot]\n  Keep this')).toEqual(
      {
        text: '  Keep this',
        attachments: ['capture.png'],
      }
    );
    expect(
      extractUserMessageDisplay(
        '[Image attached at: /tmp/capture.png]\nReview this\n@image:./docs/example.png'
      )
    ).toEqual({
      text: 'Review this\n@image:./docs/example.png',
      attachments: ['capture.png'],
    });
  });

  it.each([
    ['[Image attached: /tmp/cat.png]', 'cat.png'],
    [
      '[The user attached an image: /tmp/cat.png]\n[Examine it with the vision_analyze tool using image_url: /tmp/cat.png]',
      'cat.png',
    ],
    [
      '[The user sent an image~ Description\nIt is a cat.]\n[If you need a closer look, use vision_analyze with image_url: /tmp/cat.png ~]',
      'cat.png',
    ],
    ['[User attached PDF: /tmp/report.pdf]', 'report.pdf'],
    ['[Shared attachment] file: /tmp/report.txt', 'report.txt'],
    [
      "[The user sent a text document: 'report.md'. Its content has been included below.]",
      'report.md',
    ],
    ['[User sent audio: /tmp/meeting.mp3]', 'meeting.mp3'],
    ['[The user sent a voice message: /tmp/voice.ogg (duration 2s)]', 'voice.ogg'],
  ])('removes a sibling-engine annotation and keeps its attachment label', (annotation, name) => {
    expect(extractUserMessageDisplay(`${annotation}\n\n  **Review**  `)).toEqual({
      text: '  **Review**  ',
      attachments: [name],
    });
  });

  it('hides serialized material and context footers while keeping their attachment names', () => {
    expect(
      userMessageDisplayText(
        'User-provided attachment contents:\nFile "report.md":\nprivate\nEnd of file "report.md"\n\nFile "notes.txt":\nprivate',
        'empty',
        'en'
      )
    ).toBe('📎 report.md, notes.txt');
    expect(
      extractUserMessageDisplay(
        'Question?\r\n\r\n<oria-attached-material type="text" title="Meeting notes">private'
      )
    ).toEqual({
      text: 'Question?',
      attachments: ['Meeting notes'],
    });
    expect(extractUserMessageDisplay('Question?\n\n材料：report.pdf\n\nPrivate content')).toEqual({
      text: 'Question?',
      attachments: ['report.pdf'],
    });
    expect(userMessageDisplayText('Material: a section of my draft')).toBe(
      'Material: a section of my draft'
    );
    expect(
      userMessageDisplayText(
        'Question\n\n--- Context Warnings ---\nwarning\n--- Attached Context ---\nprivate'
      )
    ).toBe('Question');
  });

  it('unwraps steers and hides reserved edge notes and clipped context', () => {
    const prompt = '  Keep [todo]\n[System note: quoted in the middle]\n    formatting  ';
    const text = `[System: injected]\n\n[OUT-OF-BAND USER MESSAGE — fixture]\n${prompt}\n[/OUT-OF-BAND USER MESSAGE]\n\n[Triggering message id: 23]\n[Note: this message came from HUD mode on desktop]`;
    expect(userMessageDisplayText(text)).toBe(prompt);
    for (const tag of [
      'system-reminder…',
      'oria-system-context>private…',
      'memory-context…',
      'oria-context-pack>private',
      'memory-context>private</memory-context>',
    ]) {
      expect(userMessageDisplayText(`Question\n\n<${tag}`)).toBe('Question');
    }
  });

  it('parses forwarded material packets with optional user notes cleanly', () => {
    const packetWithNote = `[Oria material handoff]\nUse the excerpt as supplied material and follow the user's note.\n${JSON.stringify(
      {
        receipt: 'r-123',
        source: { kind: 'bot', conversation: 'c1', message: 'm1', title: '侦察员' },
        excerpt: '核心结论一\n核心结论二',
        note: '请基于这两条结论起草大纲',
      }
    )}`;
    expect(parseMaterialHandoffMessage(packetWithNote, 'zh')).toEqual({
      receipt: 'r-123',
      sourceTitle: '侦察员',
      sourceKind: 'bot',
      excerpt: '核心结论一\n核心结论二',
      note: '请基于这两条结论起草大纲',
    });
    expect(userMessageDisplayText(packetWithNote, '', 'zh')).toBe(
      '请基于这两条结论起草大纲\n\n转发自 侦察员\n核心结论一\n核心结论二'
    );

    const packetNoNote = `[Oria material handoff]\nUse the excerpt as supplied material.\n${JSON.stringify(
      {
        receipt: 'r-456',
        source: { kind: 'group', conversation: 'g1', message: 'e1', title: 'Research' },
        excerpt: 'Final summary',
      }
    )}`;
    expect(parseMaterialHandoffMessage(packetNoNote, 'en')).toEqual({
      receipt: 'r-456',
      sourceTitle: 'Research',
      sourceKind: 'group',
      excerpt: 'Final summary',
    });
    expect(userMessageDisplayText(packetNoNote, '', 'en')).toBe(
      'Forwarded from Research\nFinal summary'
    );
  });
});
