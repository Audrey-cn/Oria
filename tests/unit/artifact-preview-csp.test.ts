import { describe, expect, it } from 'vitest';
import { composeHtmlPreviewDocument } from '../../src/shared/utils/artifactPreview';

describe('composeHtmlPreviewDocument CSP', () => {
  it('injects a network-restricting CSP into wrapped fragments', () => {
    const doc = composeHtmlPreviewDocument('<h1>hi</h1>');
    expect(doc).toMatch(/Content-Security-Policy[^>]+><style data-ncc-preview-scrollbar>/i);
    expect(doc).toContain('::-webkit-scrollbar-track { background: transparent; }');
    expect(doc).toMatch(/default-src 'none'/);
    expect(doc).toContain('<h1>hi</h1>');
  });

  it('injects CSP into full HTML documents', () => {
    const doc = composeHtmlPreviewDocument(
      '<!doctype html><html><head></head><body>x</body></html>'
    );
    expect(doc).toMatch(/Content-Security-Policy[^>]+><style data-ncc-preview-scrollbar>/i);
    expect(doc).toContain('::-webkit-scrollbar-track { background: transparent; }');
  });
});

it('wraps doctype-only fragments so CSP still applies', () => {
  const doc = composeHtmlPreviewDocument('<!doctype html><img src="https://example.com/x">');
  expect(doc).toContain('Content-Security-Policy');
  expect(doc).toMatch(/<html[\s>]/i);
  expect(doc).toContain("default-src 'none'");
});
