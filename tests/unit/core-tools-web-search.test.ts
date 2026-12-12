import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AgentToolContext } from '@oria/agent-core';
import {
  buildSearchWebTool,
  parseBingResults,
} from '../../electron/modules/tool-registry/core-tools/web-tools';

const PUBLIC_DNS = async () => [{ address: '52.142.124.215' }];

function toolContext(): AgentToolContext {
  return {
    cwd: '/tmp',
    sessionId: 'test-session',
    conversationId: 'test-conv',
    runId: 'test-run',
    agentId: 'test-agent',
  };
}

const BING_SAMPLE_HTML = `
<html><body>
<ol id="b_results">
  <li class="b_algo">
    <h2><a href="https://docs.python.org/3/library/asyncio.html">asyncio — Asynchronous I/O</a></h2>
    <div class="b_caption"><p>asyncio is a library to write concurrent code using the async/await syntax.</p></div>
  </li>
  <li class="b_algo">
    <h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9ndWlkZQ">Decoded Redirect Result</a></h2>
    <div class="b_caption"><p>Decoded from Bing click wrapper.</p></div>
  </li>
</ol>
</body></html>
`;

describe('search_web multi-provider resilient fallback', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('falls back from DuckDuckGo HTTP 202 anti-bot challenge to Bing HTML seamlessly', async () => {
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_API_KEY;
    delete process.env.SEARXNG_URL;

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('duckduckgo.com')) {
        return new Response(
          '<html><body><div class="anomaly-modal">Please complete the following challenge</div></body></html>',
          { status: 202, headers: { 'content-type': 'text/html; charset=utf-8' } }
        );
      }
      if (target.includes('bing.com/search')) {
        return new Response(BING_SAMPLE_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
    });
    const result = (await tool.execute(
      { query: 'python asyncio', limit: 5 },
      toolContext()
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.provider).toBe('bing');
    expect(result.results).toEqual([
      {
        title: 'asyncio — Asynchronous I/O',
        url: 'https://docs.python.org/3/library/asyncio.html',
        snippet: 'asyncio is a library to write concurrent code using the async/await syntax.',
      },
      {
        title: 'Decoded Redirect Result',
        url: 'https://example.com/guide',
        snippet: 'Decoded from Bing click wrapper.',
      },
    ]);
    expect(result.attemptedProviders).toEqual([
      { provider: 'duckduckgo', status: 202, reason: 'anti_bot_challenge' },
      { provider: 'bing', status: 200, reason: 'ok' },
    ]);
  });

  it('prioritizes configured Tier-1 Tavily API and passes include_domains for domain filter', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      expect(target).toBe('https://api.tavily.com/search');
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.include_domains).toEqual(['docs.python.org']);
      expect(body.max_results).toBe(4);
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Python 3 Docs',
              url: 'https://docs.python.org/3/',
              content: 'Official Python documentation.',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: { tavilyApiKey: 'tvly-test-key' },
    });
    const result = (await tool.execute(
      { query: 'asyncio', domain: 'https://docs.python.org/3/', limit: 4 },
      toolContext()
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.provider).toBe('tavily');
    expect(result.domain).toBe('docs.python.org');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('cascades from failed Tier-1 Brave API to SearXNG JSON endpoint', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('api.search.brave.com')) {
        return new Response('rate limited', {
          status: 429,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (target.includes('search.example.org/search')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'SearXNG Result',
                url: 'https://example.org/article',
                content: 'Returned by SearXNG.',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: {
        braveApiKey: 'brave-key',
        searxngUrl: 'https://search.example.org',
      },
    });
    const result = (await tool.execute({ query: 'oria agent' }, toolContext())) as Record<
      string,
      unknown
    >;

    expect(result.success).toBe(true);
    expect(result.provider).toBe('searxng');
    expect(result.attemptedProviders).toEqual([
      { provider: 'brave', status: 429, reason: 'HTTP 429' },
      { provider: 'searxng', status: 200, reason: 'ok' },
    ]);
  });

  it('injects site:<domain> into DuckDuckGo query and rejects invalid domain filters', async () => {
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_API_KEY;
    delete process.env.SEARXNG_URL;

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toContain('q=site%3Agithub.com+oria');
      return new Response(
        '<div class="result"><a class="result__a" href="https://github.com/Audrey-cn/Oria">Oria</a><a class="result__snippet">Workspace</a></div>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    });

    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
    });

    const invalid = (await tool.execute(
      { query: 'oria', domain: 'not a valid domain!!' },
      toolContext()
    )) as Record<string, unknown>;
    expect(invalid.success).toBe(false);
    expect(String(invalid.error)).toContain('Invalid domain filter');

    const valid = (await tool.execute(
      { query: 'oria', domain: 'github.com' },
      toolContext()
    )) as Record<string, unknown>;
    expect(valid.success).toBe(true);
    expect(valid.domain).toBe('github.com');
    expect(valid.provider).toBe('duckduckgo');
  });

  it('returns structured Tier-4 degraded hint when all providers fail', async () => {
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_API_KEY;
    delete process.env.SEARXNG_URL;

    const fetchImpl = vi.fn(async () => {
      return new Response('<html><body>captcha</body></html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      });
    });

    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
    });
    const result = (await tool.execute({ query: 'anything' }, toolContext())) as Record<
      string,
      unknown
    >;

    expect(result.success).toBe(false);
    expect(result.provider).toBeNull();
    expect(result.attemptedProviders).toEqual([
      { provider: 'duckduckgo', status: 503, reason: 'HTTP 503' },
      { provider: 'bing', status: 503, reason: 'HTTP 503' },
    ]);
    expect(String(result.degradedHint)).toContain('fetch_web_content');
  });

  it('parseBingResults deduplicates and caps results cleanly', () => {
    const parsed = parseBingResults(BING_SAMPLE_HTML, 1);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].url).toBe('https://docs.python.org/3/library/asyncio.html');
  });
});
