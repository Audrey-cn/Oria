import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type BrowserBlockReason =
  | 'ssrf_blocked'
  | 'protocol_denied'
  | 'payment_host'
  | 'auth_protected_host'
  | 'captcha_or_antibot'
  | 'user_declined'
  | 'navigation_failed';

export type BrowserPauseReason =
  'NONE' | 'AUTH_REQUIRED' | 'PAYMENT_REQUIRED' | 'CAPTCHA_BLOCKED' | 'CLARIFICATION_NEEDED';

export type BrowserVisionMode = 'vision-fast' | 'vision-inherit' | 'dom-only-fallback';

export interface BrowserBlockedOriginRecord {
  origin: string;
  url: string;
  reason: BrowserBlockReason;
  detail?: string;
  at: string;
}

export interface BrowserUserDeclinedRecord {
  origin: string;
  instruction?: string;
  at: string;
}

export interface BrowserEvidenceScreenshot {
  path: string;
  sha256: string;
  origin: string;
  url: string;
  capturedAt: string;
}

export interface BrowserHostFacts {
  browserSessionId: string;
  turnIndex: number;
  visionMode: BrowserVisionMode;
  visitedOrigins: string[];
  blockedOrigins: BrowserBlockedOriginRecord[];
  userDeclinedOrigins: BrowserUserDeclinedRecord[];
  evidenceScreenshots: BrowserEvidenceScreenshot[];
  latestScreenshotPath?: string;
  pauseReason: BrowserPauseReason;
  finalUrl?: string;
  finalOrigin?: string;
  collectedAt: string;
}

export interface SensitiveUrlCheckResult {
  blocked: boolean;
  reason?: BrowserBlockReason;
  pauseReason?: BrowserPauseReason;
  detail?: string;
}

const PAYMENT_HOST_PATTERNS: readonly RegExp[] = [
  /(?:^|\.)checkout\.stripe\.com$/i,
  /(?:^|\.)buy\.stripe\.com$/i,
  /(?:^|\.)pay\.google\.com$/i,
  /(?:^|\.)paypal\.com$/i,
  /(?:^|\.)alipay\.com$/i,
  /(?:^|\.)wx\.tenpay\.com$/i,
  /(?:^|\.)pay\.weixin\.qq\.com$/i,
  /(?:^|\.)checkout\.shopify\.com$/i,
  /(?:^|\.)shop\.app$/i,
  /(?:^|\.)adyen\.com$/i,
  /(?:^|\.)braintreegateway\.com$/i,
];

const PAYMENT_PATH_PATTERN =
  /\/(?:checkout|checkouts|payment|payments|pay-now|billing\/pay|order\/pay)(?:\/|$|\?)/i;

const CAPTCHA_PATTERN =
  /recaptcha|hcaptcha|cf-turnstile|challenges\.cloudflare\.com|verify you are human|complete the security check|bot-check|anomaly-modal/i;

export function extractOriginSafe(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Host-side policy check for payment and forbidden-protocol URLs.
 * Payment pages are unconditionally blocked from autonomous agent interaction:
 * no origin permission allowlist may bypass PAYMENT_REQUIRED.
 */
export function classifySensitiveBrowserUrl(rawUrl: string): SensitiveUrlCheckResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      blocked: true,
      reason: 'protocol_denied',
      detail: `Malformed URL: ${rawUrl}`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      blocked: true,
      reason: 'protocol_denied',
      detail: `Unsupported protocol "${parsed.protocol}"`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isPaymentHost = PAYMENT_HOST_PATTERNS.some((re) => re.test(host));
  const isPaymentPath = PAYMENT_PATH_PATTERN.test(parsed.pathname);

  if (isPaymentHost || isPaymentPath) {
    return {
      blocked: true,
      reason: 'payment_host',
      pauseReason: 'PAYMENT_REQUIRED',
      detail: `Payment flow detected at ${parsed.origin}${parsed.pathname}; user must complete payment directly.`,
    };
  }

  return { blocked: false };
}

export function detectCaptchaOrAntiBotText(text: string): boolean {
  return CAPTCHA_PATTERN.test(text);
}

/**
 * Extract http(s) origins mentioned in an untrusted subagent reply and compare
 * them against host-verified `visitedOrigins` to detect hallucinated visits.
 */
export function verifySubagentClaimsAgainstHostFacts(
  untrustedReply: string,
  hostFacts: BrowserHostFacts
): { claimedOrigins: string[]; unverifiedOrigins: string[] } {
  const urlMatches = untrustedReply.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
  const claimedSet = new Set<string>();
  for (const raw of urlMatches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    const origin = extractOriginSafe(cleaned);
    if (origin) claimedSet.add(origin);
  }
  const verifiedSet = new Set(hostFacts.visitedOrigins);
  const claimedOrigins = [...claimedSet];
  const unverifiedOrigins = claimedOrigins.filter((origin) => !verifiedSet.has(origin));
  return { claimedOrigins, unverifiedOrigins };
}

export class BrowserHostFactsCollector {
  private readonly browserSessionId: string;
  private readonly evidenceDir: string;
  private turnIndex = 0;
  private visionMode: BrowserVisionMode;
  private readonly visitedOrigins: string[] = [];
  private readonly visitedSet = new Set<string>();
  private readonly blockedOrigins: BrowserBlockedOriginRecord[] = [];
  private readonly userDeclinedOrigins: BrowserUserDeclinedRecord[] = [];
  private readonly evidenceScreenshots: BrowserEvidenceScreenshot[] = [];
  private pauseReason: BrowserPauseReason = 'NONE';
  private finalUrl: string | undefined;
  private finalOrigin: string | undefined;

  constructor(options: {
    browserSessionId: string;
    evidenceDir: string;
    visionMode?: BrowserVisionMode;
  }) {
    this.browserSessionId = options.browserSessionId;
    this.evidenceDir = options.evidenceDir;
    this.visionMode = options.visionMode ?? 'vision-fast';
  }

  beginTurn(visionMode?: BrowserVisionMode): number {
    this.turnIndex += 1;
    this.pauseReason = 'NONE';
    if (visionMode) this.visionMode = visionMode;
    return this.turnIndex;
  }

  setVisionMode(visionMode: BrowserVisionMode): void {
    this.visionMode = visionMode;
  }

  getPauseReason(): BrowserPauseReason {
    return this.pauseReason;
  }

  getCurrentOrigin(): string | undefined {
    return this.finalOrigin;
  }

  recordVisitedUrl(rawUrl: string): { origin?: string; crossOrigin: boolean } {
    const origin = extractOriginSafe(rawUrl);
    if (!origin) return { crossOrigin: false };
    const crossOrigin = Boolean(this.finalOrigin && this.finalOrigin !== origin);
    if (!this.visitedSet.has(origin)) {
      this.visitedSet.add(origin);
      this.visitedOrigins.push(origin);
    }
    this.finalUrl = rawUrl;
    this.finalOrigin = origin;
    return { origin, crossOrigin };
  }

  recordBlockedUrl(rawUrl: string, reason: BrowserBlockReason, detail?: string): void {
    const origin = extractOriginSafe(rawUrl) ?? rawUrl;
    this.blockedOrigins.push({
      origin,
      url: rawUrl,
      reason,
      ...(detail ? { detail } : {}),
      at: new Date().toISOString(),
    });
    if (reason === 'payment_host') {
      this.pauseReason = 'PAYMENT_REQUIRED';
    } else if (reason === 'auth_protected_host' && this.pauseReason === 'NONE') {
      this.pauseReason = 'AUTH_REQUIRED';
    } else if (reason === 'captcha_or_antibot' && this.pauseReason === 'NONE') {
      this.pauseReason = 'CAPTCHA_BLOCKED';
    }
  }

  recordUserDeclined(originOrUrl: string, instruction?: string): void {
    const origin = extractOriginSafe(originOrUrl) ?? originOrUrl;
    this.userDeclinedOrigins.push({
      origin,
      ...(instruction ? { instruction } : {}),
      at: new Date().toISOString(),
    });
  }

  recordPause(reason: BrowserPauseReason): void {
    if (reason === 'NONE') return;
    // Never allow a softer pause reason to overwrite PAYMENT_REQUIRED.
    if (this.pauseReason === 'PAYMENT_REQUIRED') return;
    this.pauseReason = reason;
  }

  async recordScreenshot(params: {
    imageBuffer: Buffer;
    format: 'png' | 'jpeg';
    url: string;
    stepIndex: number;
  }): Promise<BrowserEvidenceScreenshot> {
    const sessionDir = path.join(this.evidenceDir, this.browserSessionId);
    await mkdir(sessionDir, { recursive: true });
    const ext = params.format === 'jpeg' ? 'jpg' : 'png';
    const fileName = `turn-${this.turnIndex}-step-${params.stepIndex}.${ext}`;
    const absPath = path.join(sessionDir, fileName);
    await writeFile(absPath, params.imageBuffer);

    const sha256 = createHash('sha256').update(params.imageBuffer).digest('hex');
    const origin = extractOriginSafe(params.url) ?? 'unknown';
    const record: BrowserEvidenceScreenshot = {
      path: absPath,
      sha256,
      origin,
      url: params.url,
      capturedAt: new Date().toISOString(),
    };
    this.evidenceScreenshots.push(record);
    return record;
  }

  snapshot(): BrowserHostFacts {
    const latest = this.evidenceScreenshots[this.evidenceScreenshots.length - 1];
    return {
      browserSessionId: this.browserSessionId,
      turnIndex: this.turnIndex,
      visionMode: this.visionMode,
      pauseReason: this.pauseReason,
      visitedOrigins: [...this.visitedOrigins],
      blockedOrigins: this.blockedOrigins.map((item) => ({ ...item })),
      userDeclinedOrigins: this.userDeclinedOrigins.map((item) => ({ ...item })),
      evidenceScreenshots: this.evidenceScreenshots.map((item) => ({ ...item })),
      ...(latest ? { latestScreenshotPath: latest.path } : {}),
      ...(this.finalUrl ? { finalUrl: this.finalUrl } : {}),
      ...(this.finalOrigin ? { finalOrigin: this.finalOrigin } : {}),
      collectedAt: new Date().toISOString(),
    };
  }
}
