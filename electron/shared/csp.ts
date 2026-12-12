import type { Session } from 'electron';

/**
 * Content Security Policy (CSP) configuration for the renderer process.
 *
 * Provides strict CSP headers to prevent XSS, clickjacking, and data exfiltration.
 * Applied via Electron's session.webRequest.onHeadersReceived hook.
 *
 * In development mode, some directives are relaxed for HMR and devtools.
 * `unsafe-eval` is intentionally never enabled: Electron flags it as an
 * insecure CSP, and Vite's module pipeline does not require it.
 */

export interface CSPConfig {
  /** Whether to use development-friendly CSP (allows localhost, eval for HMR) */
  development?: boolean;
  /** Custom nonce prefix for inline scripts (if needed) */
  noncePrefix?: string;
}

/**
 * Build a Content-Security-Policy header value based on the configuration.
 *
 * Production policy:
 * - default-src 'self'
 * - script-src 'self' (no inline scripts, no eval)
 * - style-src 'self' 'unsafe-inline' (TailwindCSS needs it)
 * - img-src 'self' data: blob: https:
 * - connect-src 'self' https: ws://127.0.0.1:* (API calls and the shared desktop)
 * - font-src 'self' data:
 * - media-src 'self' blob: (voice input)
 * - object-src 'none'
 * - frame-src 'none'
 * - base-uri 'self'
 * - form-action 'self'
 * - frame-ancestors 'none'
 */
export function buildCSPHeader(config: CSPConfig = {}): string {
  const { development = false } = config;

  const directives: string[] = [
    `default-src 'self'`,
    // In production: no eval, no inline scripts
    development ? `script-src 'self' 'unsafe-inline' http://localhost:*` : `script-src 'self'`,
    // TailwindCSS requires unsafe-inline for styles
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: https:`,
    development
      ? `connect-src 'self' https: http://localhost:* ws://localhost:* ws://127.0.0.1:*`
      : `connect-src 'self' https: ws://127.0.0.1:*`,
    `font-src 'self' data:`,
    `media-src 'self' blob:`,
    `object-src 'none'`,
    `frame-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ];

  return directives.join('; ');
}

/**
 * Decide whether a response belongs to the Electron app renderer itself.
 *
 * External websites loaded inside the built-in browser WebContentsView share
 * `session.defaultSession` for cookie sync, so overwriting their native CSP
 * with the app's strict `'self'`-only policy blocks external CSS/JS (e.g.
 * `github.githubassets.com`). Apply renderer CSP only to the app's own URLs.
 */
export function shouldApplyRendererCSP(url: string | undefined, config: CSPConfig = {}): boolean {
  if (!url) return true;
  if (url.startsWith('file://')) return true;
  if (config.development) {
    try {
      const parsed = new URL(url);
      if (
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        (parsed.port === '5173' || parsed.port === '4173')
      ) {
        return true;
      }
      const rendererUrl = process.env.ELECTRON_RENDERER_URL;
      if (rendererUrl && parsed.origin === new URL(rendererUrl).origin) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Install CSP response headers for a session before BrowserWindow content loads.
 */
export function installCSPHeaders(session: Session, config: CSPConfig = {}): void {
  const csp = buildCSPHeader(config);
  session.webRequest.onHeadersReceived({ urls: ['*://*/*', 'file://*/*'] }, (details, callback) => {
    if (!shouldApplyRendererCSP(details.url, config)) {
      callback({});
      return;
    }
    callback({
      responseHeaders: {
        ...(details.responseHeaders ?? {}),
        'Content-Security-Policy': [csp],
      },
    });
  });
}

/**
 * CSP violation report handler — logs violations for monitoring.
 */
export function formatCSPViolationReport(report: {
  documentURI?: string;
  violatedDirective?: string;
  blockedURI?: string;
  sourceFile?: string;
  lineNumber?: number;
  statusCode?: number;
}): string {
  return (
    `[CSP Violation] ${report.violatedDirective ?? 'unknown'}: ` +
    `blocked ${report.blockedURI ?? 'unknown'} ` +
    `at ${report.sourceFile ?? report.documentURI ?? 'unknown'}:` +
    `${report.lineNumber ?? '?'}`
  );
}
