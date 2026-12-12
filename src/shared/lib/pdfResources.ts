/** Resolve local PDF.js resources from the renderer document, never the attachment URL. */
export function pdfResources() {
  const root = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '../../node_modules/pdfjs-dist/';
  const base = new URL(root, window.location.href);
  return {
    standardFontDataUrl: new URL('standard_fonts/', base).href,
    cMapUrl: new URL('cmaps/', base).href,
    wasmUrl: new URL('wasm/', base).href,
    // Keep the installed JS fallbacks under the renderer's script CSP.
    useWasm: false,
    useWorkerFetch: false,
  };
}
