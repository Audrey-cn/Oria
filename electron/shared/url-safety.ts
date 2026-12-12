import { promises as dns } from 'dns';
import { isIP } from 'net';

export interface NavigationUrlValidationOptions {
  allowLocalHttp?: boolean;
  allowMailto?: boolean;
}

export type NavigationUrlValidationResult =
  { ok: true; url: string; error?: undefined } | { ok: false; error: string };

export type NavigationDnsLookup = (hostname: string) => Promise<Array<{ address: string }>>;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeIpv6Host(hostname);
  if (host === 'localhost' || host === '::1') return true;
  // Only a real IPv4 literal can be loopback. A `127.` string prefix also matched
  // attacker-controlled names such as `127.evil.test`, which are ordinary remote
  // hosts. Non-canonical literals (octal `0177.0.0.1`, integer `2130706433`) are
  // already folded to `127.0.0.1` by `new URL()` before callers reach this check.
  if (isIP(host) !== 4) return false;
  return Number(host.split('.')[0]) === 127;
}

function normalizeIpv6Host(hostname: string): string {
  const host = hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    return host.slice(1, -1);
  }
  return host;
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a === 0
  );
}

function ipv4FromMappedIpv6(hostname: string): string | null {
  const host = normalizeIpv6Host(hostname);
  if (!host.startsWith('::ffff:')) return null;

  const mapped = host.slice('::ffff:'.length);
  if (mapped.includes('.')) return mapped;

  const parts = mapped.split(':');
  if (parts.length !== 2) return null;

  const high = Number.parseInt(parts[0], 16);
  const low = Number.parseInt(parts[1], 16);
  if (!Number.isInteger(high) || !Number.isInteger(low)) return null;
  if (high < 0 || high > 0xffff || low < 0 || low > 0xffff) return null;

  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

function isPrivateIpv6(hostname: string): boolean {
  const host = normalizeIpv6Host(hostname);
  if (!host.includes(':')) return false;
  if (host === '::1') return true;

  const mappedIpv4 = ipv4FromMappedIpv6(host);
  if (mappedIpv4) {
    return isLoopbackHost(mappedIpv4) || isPrivateIpv4(mappedIpv4);
  }

  const firstGroup = Number.parseInt(host.split(':')[0] ?? '', 16);
  if (!Number.isInteger(firstGroup)) return false;

  // fc00::/7 unique-local, fe80::/10 link-local.
  return (firstGroup & 0xfe00) === 0xfc00 || (firstGroup & 0xffc0) === 0xfe80;
}

function isLocalOrPrivateHost(hostname: string): boolean {
  return isLoopbackHost(hostname) || isPrivateIpv4(hostname) || isPrivateIpv6(hostname);
}

function isIpLiteral(hostname: string): boolean {
  return isIP(normalizeIpv6Host(hostname)) !== 0;
}

export function validateExternalNavigationUrl(
  value: string,
  options: NavigationUrlValidationOptions = {}
): NavigationUrlValidationResult {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, error: 'URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: 'URL is invalid.' };
  }

  if (parsed.protocol === 'mailto:') {
    if (options.allowMailto && parsed.pathname.trim().length > 0) {
      return { ok: true, url: parsed.toString() };
    }
    return { ok: false, error: `URL protocol "${parsed.protocol}" is not allowed.` };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, error: `URL protocol "${parsed.protocol}" is not allowed.` };
  }

  if (isLoopbackHost(parsed.hostname)) {
    if (options.allowLocalHttp) return { ok: true, url: parsed.toString() };
    return { ok: false, error: 'Local URLs are not allowed here.' };
  }

  if (isPrivateIpv4(parsed.hostname) || isPrivateIpv6(parsed.hostname)) {
    return { ok: false, error: 'Private network URLs are not allowed here.' };
  }

  return { ok: true, url: parsed.toString() };
}

export async function validateExternalNavigationUrlWithDns(
  value: string,
  options: NavigationUrlValidationOptions = {},
  lookup: NavigationDnsLookup = async (hostname) => dns.lookup(hostname, { all: true })
): Promise<NavigationUrlValidationResult> {
  const staticValidation = validateExternalNavigationUrl(value, options);
  if (!staticValidation.ok) return staticValidation;

  let parsed: URL;
  try {
    parsed = new URL(staticValidation.url);
  } catch {
    return { ok: false, error: 'URL is invalid.' };
  }

  if (isIpLiteral(parsed.hostname) || isLoopbackHost(parsed.hostname)) {
    return staticValidation;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(parsed.hostname);
  } catch {
    return { ok: false, error: 'URL hostname could not be resolved.' };
  }

  if (addresses.some(({ address }) => isLocalOrPrivateHost(address))) {
    return { ok: false, error: 'URL resolves to a private network address.' };
  }

  return staticValidation;
}
