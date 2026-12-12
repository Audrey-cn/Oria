import { describe, expect, it } from 'vitest';
import {
  resolveComposerTurnIntent,
  shouldSubmitMultilineInput,
  type ComposerTurnIntent,
  type MultilineSubmitEvent,
} from '../../src/shared/utils/textareaSubmit';

describe('textarea submit shortcut', () => {
  it('submits on Enter', () => {
    expect(shouldSubmitMultilineInput({ key: 'Enter', shiftKey: false })).toBe(true);
  });

  it('keeps Shift+Enter as newline', () => {
    expect(shouldSubmitMultilineInput({ key: 'Enter', shiftKey: true })).toBe(false);
  });

  it('does not submit while IME composition is active', () => {
    expect(
      shouldSubmitMultilineInput({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: true },
      })
    ).toBe(false);
  });
});

describe('composer turn intent', () => {
  const cases: Array<{
    name: string;
    event: MultilineSubmitEvent;
    responding: boolean;
    localCommand?: boolean;
    expected: ComposerTurnIntent;
  }> = [
    {
      name: 'ignores non-Enter keys',
      event: { key: 'Escape', shiftKey: false },
      responding: false,
      expected: 'none',
    },
    {
      name: 'submits idle Enter',
      event: { key: 'Enter', shiftKey: false },
      responding: false,
      expected: 'submit',
    },
    {
      name: 'keeps idle Shift+Enter as a newline',
      event: { key: 'Enter', shiftKey: true },
      responding: false,
      expected: 'newline',
    },
    {
      name: 'submits running Enter to the existing queue path',
      event: { key: 'Enter', shiftKey: false },
      responding: true,
      expected: 'submit',
    },
    {
      name: 'keeps running Shift+Enter as a newline',
      event: { key: 'Enter', shiftKey: true },
      responding: true,
      expected: 'newline',
    },
    {
      name: 'steers a running turn with Control+Enter',
      event: { key: 'Enter', shiftKey: false, ctrlKey: true },
      responding: true,
      expected: 'steer',
    },
    {
      name: 'steers a running turn with Meta+Enter',
      event: { key: 'Enter', shiftKey: false, metaKey: true },
      responding: true,
      expected: 'steer',
    },
    {
      name: 'keeps a local command on the submit path while running',
      event: { key: 'Enter', shiftKey: false, metaKey: true },
      responding: true,
      localCommand: true,
      expected: 'submit',
    },
    {
      name: 'ignores React composition Enter',
      event: { key: 'Enter', shiftKey: false, isComposing: true },
      responding: true,
      expected: 'none',
    },
    {
      name: 'ignores native composition Enter',
      event: {
        key: 'Enter',
        shiftKey: false,
        metaKey: true,
        nativeEvent: { isComposing: true },
      },
      responding: true,
      expected: 'none',
    },
  ];

  it.each(cases)('$name', ({ event, responding, localCommand, expected }) => {
    expect(
      resolveComposerTurnIntent(event, {
        isResponding: responding,
        isLocalComposerCommand: localCommand ?? false,
      })
    ).toBe(expected);
  });
});
