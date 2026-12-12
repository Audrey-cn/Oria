// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../../src/shared/utils/helpers';

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const execDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand');
afterEach(() => {
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (execDescriptor) Object.defineProperty(document, 'execCommand', execDescriptor);
  else Reflect.deleteProperty(document, 'execCommand');
});

function removeClipboard() {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
}

describe('copyText without the Clipboard API', () => {
  it('copies the requested text with the DOM fallback and removes its temporary textarea', async () => {
    removeClipboard();
    const execCommand = vi.fn((command: string) => {
      expect(command).toBe('copy');
      expect(document.querySelector('textarea')?.value).toBe('page evidence');
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    expect(await copyText('page evidence')).toBe(true);
    expect(execCommand).toHaveBeenCalledOnce();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('reports failure when neither Clipboard API nor DOM copy is available', async () => {
    removeClipboard();
    Object.defineProperty(document, 'execCommand', { configurable: true, value: undefined });
    expect(await copyText('page evidence')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('reports failure when the DOM copy fallback returns false', async () => {
    removeClipboard();
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    expect(await copyText('page evidence')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });
});
