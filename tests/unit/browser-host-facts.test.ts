import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BrowserHostFactsCollector,
  classifySensitiveBrowserUrl,
  detectCaptchaOrAntiBotText,
  verifySubagentClaimsAgainstHostFacts,
} from '../../electron/modules/browser/host-facts';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oria-host-facts-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('BROWSER_HOST_FACTS collector & sensitive URL policy', () => {
  it('blocks payment hosts and checkout paths unconditionally with PAYMENT_REQUIRED', () => {
    expect(
      classifySensitiveBrowserUrl('https://checkout.stripe.com/c/pay/cs_test_123')
    ).toMatchObject({
      blocked: true,
      reason: 'payment_host',
      pauseReason: 'PAYMENT_REQUIRED',
    });
    expect(classifySensitiveBrowserUrl('https://store.example.com/checkout/step-2')).toMatchObject({
      blocked: true,
      reason: 'payment_host',
      pauseReason: 'PAYMENT_REQUIRED',
    });
    expect(classifySensitiveBrowserUrl('javascript:alert(1)')).toMatchObject({
      blocked: true,
      reason: 'protocol_denied',
    });
    expect(classifySensitiveBrowserUrl('https://docs.python.org/3/')).toEqual({ blocked: false });
  });

  it('detects CAPTCHA and anti-bot challenge signatures', () => {
    expect(detectCaptchaOrAntiBotText('Please verify you are human via Cloudflare Turnstile')).toBe(
      true
    );
    expect(detectCaptchaOrAntiBotText('Normal documentation page content')).toBe(false);
  });

  it('records visited origins, blocked origins, user declines, and SHA-256 screenshot evidence', async () => {
    const evidenceDir = await makeTempDir();
    const collector = new BrowserHostFactsCollector({
      browserSessionId: 'bs-test-1',
      evidenceDir,
      visionMode: 'vision-fast',
    });
    collector.beginTurn();

    expect(collector.recordVisitedUrl('https://example.com/home')).toEqual({
      origin: 'https://example.com',
      crossOrigin: false,
    });
    expect(collector.recordVisitedUrl('https://example.com/docs')).toEqual({
      origin: 'https://example.com',
      crossOrigin: false,
    });
    expect(collector.recordVisitedUrl('https://github.com/Audrey-cn/Oria')).toEqual({
      origin: 'https://github.com',
      crossOrigin: true,
    });

    collector.recordBlockedUrl(
      'https://checkout.stripe.com/pay',
      'payment_host',
      'Stripe checkout'
    );
    // Softer pause must not downgrade PAYMENT_REQUIRED
    collector.recordPause('CLARIFICATION_NEEDED');
    collector.recordUserDeclined('https://restricted.example.org/admin', 'Do not open admin panel');

    const pngBytes = Buffer.from('fake-png-binary-payload');
    const shot = await collector.recordScreenshot({
      imageBuffer: pngBytes,
      format: 'png',
      url: 'https://github.com/Audrey-cn/Oria',
      stepIndex: 3,
    });

    expect(shot.sha256).toHaveLength(64);
    expect(await readFile(shot.path)).toEqual(pngBytes);

    const facts = collector.snapshot();
    expect(facts.visitedOrigins).toEqual(['https://example.com', 'https://github.com']);
    expect(facts.blockedOrigins).toHaveLength(1);
    expect(facts.blockedOrigins[0].reason).toBe('payment_host');
    expect(facts.pauseReason).toBe('PAYMENT_REQUIRED');
    expect(facts.userDeclinedOrigins).toHaveLength(1);
    expect(facts.userDeclinedOrigins[0].origin).toBe('https://restricted.example.org');
    expect(facts.latestScreenshotPath).toBe(shot.path);
    expect(facts.evidenceScreenshots).toHaveLength(1);
  });

  it('flags hallucinated origins in untrusted subagent replies that are absent from hostFacts', async () => {
    const evidenceDir = await makeTempDir();
    const collector = new BrowserHostFactsCollector({
      browserSessionId: 'bs-audit-1',
      evidenceDir,
    });
    collector.beginTurn();
    collector.recordVisitedUrl('https://example.com/pricing');

    const audit = verifySubagentClaimsAgainstHostFacts(
      'I checked https://example.com/pricing and also verified https://hallucinated.invalid/report.',
      collector.snapshot()
    );

    expect(audit.claimedOrigins).toEqual(['https://example.com', 'https://hallucinated.invalid']);
    expect(audit.unverifiedOrigins).toEqual(['https://hallucinated.invalid']);
  });
});
