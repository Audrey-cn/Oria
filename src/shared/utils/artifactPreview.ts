import DOMPurify from 'dompurify';

/** Offline-leaning CSP for sandboxed HTML previews (no network, no framing out). */
const HTML_PREVIEW_CSP =
  "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none';";

export function composeHtmlPreviewDocument(content: string): string {
  const trimmed = content.trimStart();
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}" />`;
  const previewHead = `${cspTag}<style data-ncc-preview-scrollbar>
::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.22); border-radius: 999px; }
html:not(:hover)::-webkit-scrollbar-thumb,
html:not(:hover) ::-webkit-scrollbar-thumb { background: transparent; }
</style>`;
  if (/^<!doctype html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    // Inject CSP as early as possible without rewriting the document structure.
    if (/<head[\s>]/i.test(content)) {
      return content.replace(/<head([^>]*)>/i, `<head$1>${previewHead}`);
    }
    if (/<html[\s>]/i.test(content)) {
      return content.replace(/<html([^>]*)>/i, `<html$1><head>${previewHead}</head>`);
    }
    // <!doctype html> with omitted <html>/<head>: wrap so CSP still applies.
    return `<!doctype html><html><head>${previewHead}</head><body>${content.replace(/^<!doctype html>/i, '')}</body></html>`;
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${previewHead}
<style>:root { color-scheme: light; } html, body { margin: 0; background: #ffffff; }</style>
</head>
<body>
${content}
</body>
</html>`;
}

export function sanitizeSvgPreview(content: string): string | null {
  try {
    const purifier = DOMPurify(window);
    if (!purifier || typeof purifier.sanitize !== 'function') return null;
    const sanitized = purifier.sanitize(content, {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
    return typeof sanitized === 'string' && sanitized.trim() ? sanitized : null;
  } catch {
    return null;
  }
}
