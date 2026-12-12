import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import {
  validateExternalNavigationUrlWithDns,
  type NavigationDnsLookup,
} from '../../../shared/url-safety';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_CHARS = 24_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_REDIRECTS = 5;

export interface WebSearchConfig {
  tavilyApiKey?: string;
  braveApiKey?: string;
  searxngUrl?: string;
}

export interface WebToolOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: NavigationDnsLookup;
  timeoutMs?: number;
  searchConfig?: WebSearchConfig;
}

interface PublicResponse {
  response: Response;
  finalUrl: string;
  body: string;
  truncatedBytes: boolean;
}

function linkedAbortSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number
): {
  signal: AbortSignal;
  dispose: () => void;
} {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error('Network request timed out.')),
    timeoutMs
  );
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

async function readBoundedBody(response: Response): Promise<{ body: string; truncated: boolean }> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    return { body: '', truncated: true };
  }

  if (!response.body) return { body: '', truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const remaining = MAX_RESPONSE_BYTES - total;
      if (remaining <= 0) {
        truncated = true;
        await reader.cancel();
        break;
      }
      const chunk = next.value.length > remaining ? next.value.slice(0, remaining) : next.value;
      chunks.push(chunk);
      total += chunk.length;
      if (chunk.length < next.value.length) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const body = new TextDecoder().decode(bytes);
  return { body, truncated };
}

async function requestPublicUrl(
  initialUrl: string,
  context: AgentToolContext,
  options: WebToolOptions,
  headers: Record<string, string>,
  requestInit?: { method?: 'GET' | 'POST'; body?: string }
): Promise<PublicResponse> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const abort = linkedAbortSignal(context.signal, timeoutMs);
  let currentUrl = initialUrl;

  try {
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const validation = await validateExternalNavigationUrlWithDns(
        currentUrl,
        {},
        options.dnsLookup
      );
      if (!validation.ok) throw new Error(validation.error);
      currentUrl = validation.url;

      const init: RequestInit = {
        headers,
        redirect: 'manual',
        signal: abort.signal,
      };
      if (requestInit?.method) init.method = requestInit.method;
      if (requestInit?.body !== undefined) init.body = requestInit.body;

      const response = await fetchImpl(currentUrl, init);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location)
          throw new Error(`Redirect response ${response.status} did not include a location.`);
        if (redirectCount === MAX_REDIRECTS) throw new Error('Too many redirects.');
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (
        contentType &&
        !contentType.startsWith('text/') &&
        !contentType.includes('json') &&
        !contentType.includes('xml') &&
        !contentType.includes('xhtml')
      ) {
        await response.body?.cancel();
        throw new Error(`Unsupported response content type: ${contentType}.`);
      }
      const body = await readBoundedBody(response);
      return {
        response,
        finalUrl: currentUrl,
        body: body.body,
        truncatedBytes: body.truncated,
      };
    }
    throw new Error('Too many redirects.');
  } finally {
    abort.dispose();
  }
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_match, entity: string) => {
    if (entity.startsWith('#')) {
      const hex = entity[1]?.toLowerCase() === 'x';
      const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : ' ';
    }
    return named[entity.toLowerCase()] ?? ' ';
  });
}

function readableContent(body: string, contentType: string): string {
  if (contentType.includes('json')) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }
  if (!contentType.includes('html') && !/<(?:html|body|main|article)\b/i.test(body)) return body;
  return decodeHtmlEntities(
    body
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--([\s\S]*?)-->/g, ' ')
      .replace(/<\/?(?:p|div|section|article|main|header|footer|h[1-6]|li|br|tr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function recordInput(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

export function buildResearchEvidenceValidatorTool(): AgentTool {
  return {
    name: 'validate_research_evidence',
    description:
      'Validate research claims against host-owned evidence receipts. Every source must use a sourceId returned by a successful search/fetch tool call; model-supplied URLs and independence groups are not accepted.',
    inputSchema: {
      type: 'object',
      properties: {
        taskType: {
          type: 'string',
          enum: ['lookup', 'overview', 'evaluation'],
          description: 'Depth of the research task.',
        },
        claims: {
          type: 'array',
          description: 'Central claims and the sources that support each claim.',
          items: {
            type: 'object',
            properties: {
              claim: { type: 'string' },
              kind: { type: 'string', enum: ['observed', 'source_claim', 'inference'] },
              sources: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    sourceId: {
                      type: 'string',
                      description: 'Host-issued sourceId from an evidenceReceipts tool result.',
                    },
                    sourceType: {
                      type: 'string',
                      enum: ['primary', 'independent', 'community', 'interested_party'],
                    },
                  },
                  required: ['sourceId', 'sourceType'],
                },
              },
            },
            required: ['claim', 'kind', 'sources'],
          },
        },
      },
      required: ['taskType', 'claims'],
    },
    execute: async () => ({
      ready: false,
      receiptProvenance: 'unavailable',
      issues: ['Research evidence must be validated by the run-local host-owned receipt ledger.'],
      guidance: 'Run this tool through the native agent host after fetching original sources.',
    }),
  };
}

export function buildFetchWebContentTool(options: WebToolOptions = {}): AgentTool {
  return {
    name: 'fetch_web_content',
    description:
      'Fetch readable content from a known public HTTP(S) URL without opening a GUI browser. Use this for documentation, articles, APIs, and ordinary URL retrieval; it blocks local/private network targets.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTP(S) URL to fetch.' },
        maxChars: {
          type: 'number',
          description: 'Maximum readable characters to return (500-50000, default 24000).',
        },
      },
      required: ['url'],
    },
    timeoutMs: (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 2_000,
    retryable: true,
    maxRetries: 1,
    execute: async (rawInput: unknown, context: AgentToolContext) => {
      const input = recordInput(rawInput);
      const url = typeof input.url === 'string' ? input.url.trim() : '';
      if (!url) return { success: false, error: 'URL is required.' };
      const maxChars = Math.min(50_000, Math.max(500, Number(input.maxChars) || DEFAULT_MAX_CHARS));
      try {
        const fetched = await requestPublicUrl(url, context, options, {
          Accept: 'text/html,application/json,text/plain,application/xml;q=0.9,*/*;q=0.1',
          'User-Agent': 'Oria-Agent/1.0',
        });
        const contentType = fetched.response.headers.get('content-type') ?? '';
        const content = readableContent(fetched.body, contentType);
        const truncated = fetched.truncatedBytes || content.length > maxChars;
        return {
          success: fetched.response.ok,
          url: fetched.finalUrl,
          status: fetched.response.status,
          contentType,
          content: content.slice(0, maxChars),
          truncated,
          ...(!fetched.response.ok
            ? { error: `Request failed with HTTP ${fetched.response.status}.` }
            : {}),
        };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  };
}

function decodeSearchResultUrl(rawHref: string): string | undefined {
  const href = decodeHtmlEntities(rawHref).trim();
  try {
    const parsed = new URL(href.startsWith('//') ? `https:${href}` : href);
    if (parsed.hostname.endsWith('duckduckgo.com') && parsed.pathname.startsWith('/l/')) {
      const target = parsed.searchParams.get('uddg');
      if (!target) return undefined;
      const targetUrl = new URL(target);
      return ['http:', 'https:'].includes(targetUrl.protocol) ? targetUrl.toString() : undefined;
    }
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function parseDuckDuckGoResults(
  body: string,
  limit: number
): Array<{ title: string; url: string; snippet: string }> {
  const matches = [
    ...body.matchAll(
      /<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
    ),
  ];
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const seen = new Set<string>();
  for (let index = 0; index < matches.length && results.length < limit; index += 1) {
    const match = matches[index];
    const url = decodeSearchResultUrl(match[1] ?? '');
    if (!url || seen.has(url)) continue;
    const title = readableContent(match[2] ?? '', 'text/html').trim();
    if (!title) continue;
    const nextStart = matches[index + 1]?.index ?? body.length;
    const nearby = body.slice((match.index ?? 0) + match[0].length, nextStart);
    const snippetMatch = nearby.match(
      /<a\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i
    );
    seen.add(url);
    results.push({
      title,
      url,
      snippet: readableContent(snippetMatch?.[1] ?? '', 'text/html').trim(),
    });
  }
  return results;
}

interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

interface SearchProviderAttempt {
  provider: 'tavily' | 'brave' | 'searxng' | 'duckduckgo' | 'bing';
  status?: number;
  reason: string;
}

const DOMAIN_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const DDG_ANTIBOT_RE =
  /anomaly-modal|bot-check|Please complete the following challenge|Unfortunately,\s*bots\s+use\s+DuckDuckGo/i;

const BING_ANTIBOT_RE = /b_captcha|verify you are human|one last step.*captcha/i;

function normalizeDomainFilter(raw: unknown): { domain?: string; error?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') {
    return { error: 'Invalid domain filter. Provide a hostname string such as "docs.python.org".' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const stripped = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();
  if (!DOMAIN_HOSTNAME_RE.test(stripped)) {
    return {
      error: `Invalid domain filter "${trimmed}". Provide a valid hostname such as "docs.python.org".`,
    };
  }
  return { domain: stripped };
}

function decodeBingResultUrl(rawHref: string): string | null {
  const href = decodeHtmlEntities(rawHref).trim();
  if (!href) return null;
  try {
    const parsed = new URL(href);
    // Bing wraps some organic links in https://www.bing.com/ck/a?...&u=a1<base64url>
    if (
      (parsed.hostname === 'www.bing.com' || parsed.hostname === 'bing.com') &&
      parsed.pathname.startsWith('/ck/a')
    ) {
      const encoded = parsed.searchParams.get('u');
      if (encoded && encoded.startsWith('a1')) {
        const b64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
          return decoded;
        }
      }
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function parseBingResults(html: string, limit: number): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const seen = new Set<string>();
  const blockPattern = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockPattern.exec(html)) !== null && results.length < limit) {
    const block = match[1];
    const linkMatch = /<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(
      block
    );
    if (!linkMatch) continue;
    const url = decodeBingResultUrl(linkMatch[1]);
    if (!url || seen.has(url)) continue;
    const title = readableContent(linkMatch[2], 'text/html').trim();
    if (!title) continue;
    const snippetMatch =
      /<div\b[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(
        block
      ) ?? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    seen.add(url);
    results.push({
      title,
      url,
      snippet: readableContent(snippetMatch?.[1] ?? '', 'text/html').trim(),
    });
  }
  return results;
}

function resolveSearchConfig(options: WebToolOptions): Required<WebSearchConfig> {
  const cfg = options.searchConfig;
  return {
    tavilyApiKey: (cfg?.tavilyApiKey ?? process.env.TAVILY_API_KEY ?? '').trim(),
    braveApiKey: (cfg?.braveApiKey ?? process.env.BRAVE_API_KEY ?? '').trim(),
    searxngUrl: (cfg?.searxngUrl ?? process.env.SEARXNG_URL ?? '').trim().replace(/\/+$/, ''),
  };
}

function normalizeJsonSearchItems(rawItems: unknown, limit: number): SearchResultItem[] {
  if (!Array.isArray(rawItems)) return [];
  const results: SearchResultItem[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    if (results.length >= limit) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const snippetSource =
      typeof rec.content === 'string'
        ? rec.content
        : typeof rec.description === 'string'
          ? rec.description
          : typeof rec.snippet === 'string'
            ? rec.snippet
            : '';
    if (!url || !title || seen.has(url)) continue;
    if (!url.startsWith('http://') && !url.startsWith('https://')) continue;
    seen.add(url);
    results.push({ title, url, snippet: snippetSource.trim() });
  }
  return results;
}

export function buildSearchWebTool(options: WebToolOptions = {}): AgentTool {
  return {
    name: 'search_web',
    description:
      'Discover public web sources without opening a GUI browser, with automatic multi-provider fallback (Tavily/Brave/SearXNG → DuckDuckGo → Bing) and optional domain prioritization. Search results and snippets are discovery leads only; fetch and inspect the original source before using it as evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Web search query.' },
        limit: { type: 'number', description: 'Maximum results from 1 to 10 (default 6).' },
        domain: {
          type: 'string',
          description:
            'Optional hostname to prioritize or restrict search results to (e.g. "docs.python.org").',
        },
      },
      required: ['query'],
    },
    timeoutMs: (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 2_000,
    retryable: true,
    maxRetries: 1,
    execute: async (rawInput: unknown, context: AgentToolContext) => {
      const input = recordInput(rawInput);
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, 256) : '';
      if (!query) return { success: false, error: 'Web search query is required.' };
      const domainCheck = normalizeDomainFilter(input.domain);
      if (domainCheck.error) return { success: false, error: domainCheck.error };
      const domain = domainCheck.domain;
      const limit = Math.min(10, Math.max(1, Number(input.limit) || 6));
      const effectiveQuery = domain ? `site:${domain} ${query}` : query;
      const config = resolveSearchConfig(options);
      const attemptedProviders: SearchProviderAttempt[] = [];
      const evidencePolicy =
        'Search results are discovery leads, not evidence. Fetch each original source before citing its claims.';

      const buildSuccess = (
        provider: SearchProviderAttempt['provider'],
        results: SearchResultItem[]
      ) => ({
        success: true,
        query,
        ...(domain ? { domain } : {}),
        provider,
        attemptedProviders,
        results,
        evidencePolicy,
      });

      // Tier 1a: Tavily Search API (if configured)
      if (config.tavilyApiKey) {
        try {
          const payloadBody = JSON.stringify({
            api_key: config.tavilyApiKey,
            query,
            max_results: limit,
            search_depth: 'basic',
            ...(domain ? { include_domains: [domain] } : {}),
          });
          const fetched = await requestPublicUrl(
            'https://api.tavily.com/search',
            context,
            options,
            {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'User-Agent': 'Oria-Agent/1.0',
            },
            { method: 'POST', body: payloadBody }
          );
          if (!fetched.response.ok) {
            attemptedProviders.push({
              provider: 'tavily',
              status: fetched.response.status,
              reason: `HTTP ${fetched.response.status}`,
            });
          } else {
            const parsed = JSON.parse(fetched.body) as { results?: unknown };
            const results = normalizeJsonSearchItems(parsed.results, limit);
            if (results.length > 0) {
              attemptedProviders.push({
                provider: 'tavily',
                status: fetched.response.status,
                reason: 'ok',
              });
              return buildSuccess('tavily', results);
            }
            attemptedProviders.push({
              provider: 'tavily',
              status: fetched.response.status,
              reason: 'empty_results',
            });
          }
        } catch (error) {
          attemptedProviders.push({ provider: 'tavily', reason: errorMessage(error) });
        }
      }

      // Tier 1b: Brave Search API (if configured)
      if (config.braveApiKey) {
        try {
          const braveUrl = `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({
            q: effectiveQuery,
            count: String(limit),
          }).toString()}`;
          const fetched = await requestPublicUrl(braveUrl, context, options, {
            Accept: 'application/json',
            'X-Subscription-Token': config.braveApiKey,
            'User-Agent': 'Oria-Agent/1.0',
          });
          if (!fetched.response.ok) {
            attemptedProviders.push({
              provider: 'brave',
              status: fetched.response.status,
              reason: `HTTP ${fetched.response.status}`,
            });
          } else {
            const parsed = JSON.parse(fetched.body) as { web?: { results?: unknown } };
            const results = normalizeJsonSearchItems(parsed.web?.results, limit);
            if (results.length > 0) {
              attemptedProviders.push({
                provider: 'brave',
                status: fetched.response.status,
                reason: 'ok',
              });
              return buildSuccess('brave', results);
            }
            attemptedProviders.push({
              provider: 'brave',
              status: fetched.response.status,
              reason: 'empty_results',
            });
          }
        } catch (error) {
          attemptedProviders.push({ provider: 'brave', reason: errorMessage(error) });
        }
      }

      // Tier 1c: SearXNG JSON endpoint (if configured)
      if (config.searxngUrl) {
        try {
          const searxUrl = `${config.searxngUrl}/search?${new URLSearchParams({
            q: effectiveQuery,
            format: 'json',
          }).toString()}`;
          const fetched = await requestPublicUrl(searxUrl, context, options, {
            Accept: 'application/json',
            'User-Agent': 'Oria-Agent/1.0',
          });
          if (!fetched.response.ok) {
            attemptedProviders.push({
              provider: 'searxng',
              status: fetched.response.status,
              reason: `HTTP ${fetched.response.status}`,
            });
          } else {
            const parsed = JSON.parse(fetched.body) as { results?: unknown };
            const results = normalizeJsonSearchItems(parsed.results, limit);
            if (results.length > 0) {
              attemptedProviders.push({
                provider: 'searxng',
                status: fetched.response.status,
                reason: 'ok',
              });
              return buildSuccess('searxng', results);
            }
            attemptedProviders.push({
              provider: 'searxng',
              status: fetched.response.status,
              reason: 'empty_results',
            });
          }
        } catch (error) {
          attemptedProviders.push({ provider: 'searxng', reason: errorMessage(error) });
        }
      }

      // Tier 2: DuckDuckGo HTML (zero-config default) with anti-bot detection
      try {
        const ddgUrl = `https://html.duckduckgo.com/html/?${new URLSearchParams({
          q: effectiveQuery,
        }).toString()}`;
        const fetched = await requestPublicUrl(ddgUrl, context, options, {
          Accept: 'text/html,application/xhtml+xml;q=0.9',
          'User-Agent': 'Mozilla/5.0 (compatible; Oria-Agent/1.0; +https://github.com)',
        });
        if (fetched.response.status === 202 || DDG_ANTIBOT_RE.test(fetched.body)) {
          attemptedProviders.push({
            provider: 'duckduckgo',
            status: fetched.response.status,
            reason: 'anti_bot_challenge',
          });
        } else if (!fetched.response.ok) {
          attemptedProviders.push({
            provider: 'duckduckgo',
            status: fetched.response.status,
            reason: `HTTP ${fetched.response.status}`,
          });
        } else {
          const results = parseDuckDuckGoResults(fetched.body, limit);
          if (results.length > 0) {
            attemptedProviders.push({
              provider: 'duckduckgo',
              status: fetched.response.status,
              reason: 'ok',
            });
            return buildSuccess('duckduckgo', results);
          }
          attemptedProviders.push({
            provider: 'duckduckgo',
            status: fetched.response.status,
            reason: 'empty_results',
          });
        }
      } catch (error) {
        attemptedProviders.push({ provider: 'duckduckgo', reason: errorMessage(error) });
      }

      // Tier 3: Bing HTML fallback when DuckDuckGo is challenged/blocked/empty
      try {
        const bingUrl = `https://www.bing.com/search?${new URLSearchParams({
          q: effectiveQuery,
          count: String(limit),
        }).toString()}`;
        const fetched = await requestPublicUrl(bingUrl, context, options, {
          Accept: 'text/html,application/xhtml+xml;q=0.9',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        });
        if (BING_ANTIBOT_RE.test(fetched.body)) {
          attemptedProviders.push({
            provider: 'bing',
            status: fetched.response.status,
            reason: 'anti_bot_challenge',
          });
        } else if (!fetched.response.ok) {
          attemptedProviders.push({
            provider: 'bing',
            status: fetched.response.status,
            reason: `HTTP ${fetched.response.status}`,
          });
        } else {
          const results = parseBingResults(fetched.body, limit);
          if (results.length > 0) {
            attemptedProviders.push({
              provider: 'bing',
              status: fetched.response.status,
              reason: 'ok',
            });
            return buildSuccess('bing', results);
          }
          attemptedProviders.push({
            provider: 'bing',
            status: fetched.response.status,
            reason: 'empty_results',
          });
        }
      } catch (error) {
        attemptedProviders.push({ provider: 'bing', reason: errorMessage(error) });
      }

      // Tier 4: Structured degraded response
      const summary = attemptedProviders.map((a) => `${a.provider}(${a.reason})`).join(', ');
      return {
        success: false,
        query,
        ...(domain ? { domain } : {}),
        provider: null,
        attemptedProviders,
        error: `All web search providers failed or returned no results: ${summary}.`,
        degradedHint:
          'Direct web search is temporarily unavailable or rate-limited. If you have a known URL, use fetch_web_content directly; for repositories, use search_github_repositories.',
      };
    },
  };
}

interface GitHubRepositoryItem {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  stargazers_count?: unknown;
  language?: unknown;
  updated_at?: unknown;
}

export function buildSearchGitHubRepositoriesTool(options: WebToolOptions = {}): AgentTool {
  return {
    name: 'search_github_repositories',
    description:
      'Search public GitHub repositories through the GitHub REST API without launching a browser. Use this first when the user asks to find a project or repository on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'GitHub repository search query.' },
        limit: { type: 'number', description: 'Maximum results from 1 to 20 (default 8).' },
      },
      required: ['query'],
    },
    timeoutMs: (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 2_000,
    retryable: true,
    maxRetries: 1,
    execute: async (rawInput: unknown, context: AgentToolContext) => {
      const input = recordInput(rawInput);
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, 256) : '';
      if (!query) return { success: false, error: 'GitHub search query is required.' };
      const limit = Math.min(20, Math.max(1, Number(input.limit) || 8));
      const params = new URLSearchParams({ q: query, per_page: String(limit) });
      const url = `https://api.github.com/search/repositories?${params.toString()}`;
      try {
        const fetched = await requestPublicUrl(url, context, options, {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Oria-Agent/1.0',
          'X-GitHub-Api-Version': '2022-11-28',
        });
        let payload: { total_count?: unknown; items?: unknown; message?: unknown };
        try {
          payload = JSON.parse(fetched.body) as typeof payload;
        } catch {
          return { success: false, error: 'GitHub returned an invalid JSON response.' };
        }
        if (!fetched.response.ok) {
          const detail = typeof payload.message === 'string' ? payload.message : 'request failed';
          return {
            success: false,
            status: fetched.response.status,
            error: `GitHub search failed: ${detail}.`,
          };
        }
        const items = Array.isArray(payload.items) ? payload.items : [];
        return {
          success: true,
          query,
          totalCount: typeof payload.total_count === 'number' ? payload.total_count : items.length,
          items: items.slice(0, limit).map((raw) => {
            const item = raw as GitHubRepositoryItem;
            return {
              fullName: typeof item.full_name === 'string' ? item.full_name : '',
              url: typeof item.html_url === 'string' ? item.html_url : '',
              description: typeof item.description === 'string' ? item.description : null,
              stars: typeof item.stargazers_count === 'number' ? item.stargazers_count : 0,
              language: typeof item.language === 'string' ? item.language : null,
              updatedAt: typeof item.updated_at === 'string' ? item.updated_at : null,
            };
          }),
        };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  };
}

export function buildWebResearchTools(options: WebToolOptions = {}): AgentTool[] {
  return [
    buildSearchWebTool(options),
    buildFetchWebContentTool(options),
    buildSearchGitHubRepositoriesTool(options),
  ];
}
