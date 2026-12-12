import { describe, expect, it } from 'vitest';
import {
  previewKindForPath,
  shouldOpenQuickLook,
} from '../../src/modules/chat-shell/model/artifactPreviewKind';

describe('previewKindForPath', () => {
  it('routes common previewable types', () => {
    expect(previewKindForPath('a/b/report.html')).toBe('html');
    expect(previewKindForPath('notes.md')).toBe('markdown');
    expect(previewKindForPath('src/app.ts')).toBe('code');
    expect(previewKindForPath('readme.txt')).toBe('text');
    expect(previewKindForPath('shot.png')).toBe('image');
    expect(previewKindForPath('deck.pdf')).toBe('pdf');
    expect(previewKindForPath('https://example.com/x')).toBe('url');
  });

  it('marks archives and binaries unsupported (system open)', () => {
    expect(previewKindForPath('a.zip')).toBe('unsupported');
    expect(previewKindForPath('a.exe')).toBe('unsupported');
    expect(shouldOpenQuickLook('a.zip')).toBe(false);
    expect(shouldOpenQuickLook('deck.pdf')).toBe(true);
  });
});
