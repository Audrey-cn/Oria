import { createHash, verify } from 'node:crypto';
import { z } from 'zod';
import type { RpeBuild, RpeChannel, RpeComponentState } from '../../shared/rpe-workflow';
import { COMPONENT_KEY } from './component-key';

export const BUNDLED: RpeBuild = {
  version: '2.5.0',
  revision: '7799b02d12711e5084f3ef8f7e2a879475b0533b',
  sha256: '65d9a5de98afa5720be0e3476d7ca64d3228bde6ee58dec54873a2919c34eae9',
  track: 'bundled',
  notes: '',
};
// Pinned origin for pre-upgrade selection validation and previous-desktop rehearsals.
export const LEGACY_BUNDLE: RpeBuild = {
  version: '2.4.2',
  revision: '6c3683f08e698a6912b37dfc10c46f779bb9e788',
  sha256: '6a91f201303220759fdac9509c5cd600b0148a13466a482c4dec29a3e9f799cb',
  track: 'bundled',
  notes: '',
};
export const MAX_WHEEL = 16 * 1024 * 1024;
export const CHANNEL_URL =
  'https://raw.githubusercontent.com/Audrey-cn/Oria/master/runtime/rpe-wheels/channel-v3.json';
export const RELEASE_URL = 'https://api.github.com/repos/Audrey-cn/rpe-harness/releases/latest';
export const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const channel = z.enum(['verified', 'upstream', 'preview']);
export const version = z
  .string()
  .regex(/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})(?:rc[1-9]\d{0,5})?$/);
export const envelope = z.strictObject({
  payload: z
    .string()
    .min(1)
    .max(256 * 1024),
  signature: z.string().length(88),
});
const entry = z
  .strictObject({
    version,
    sha256: sha,
    revision: z.string().regex(/^[a-f0-9]{40}$/),
    size: z.number().int().positive().max(MAX_WHEEL),
    track: channel,
    notes: z.string().max(2000),
    base: sha,
    host: z.literal('rpe.host/v1'),
    database: z.enum(['bidirectional-v1', 'isolated-v1']),
  })
  .refine((b) => !b.version.includes('rc') || b.track === 'preview');
const catalog = z.strictObject({
  schema: z.literal(1),
  sequence: z.number().int().positive(),
  entries: z.array(entry).max(64),
});
export type SignedCatalog = z.infer<typeof envelope>;
export type Release = z.infer<typeof entry>;
export type Catalog = z.infer<typeof catalog>;

export class ComponentFailure extends Error {
  constructor(readonly problem: NonNullable<RpeComponentState['problem']>) {
    super(problem);
  }
}

export function readCatalog(input: unknown, publicKey = COMPONENT_KEY) {
  try {
    const signed = envelope.parse(input);
    const data = Buffer.from(signed.payload, 'base64');
    const signature = Buffer.from(signed.signature, 'base64');
    if (
      data.toString('base64') !== signed.payload ||
      signature.toString('base64') !== signed.signature ||
      !verify(
        null,
        data,
        { key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' },
        signature
      )
    )
      throw new Error();
    const parsed = catalog.parse(JSON.parse(data.toString('utf8')));
    for (const field of ['version', 'sha256'] as const) {
      const keys = parsed.entries.map((e) => e.base + '_' + e[field]);
      if (new Set(keys).size !== keys.length) throw new Error();
    }
    return { signed, ...parsed };
  } catch {
    throw new ComponentFailure('untrusted');
  }
}

export function newer(a: string, b: string) {
  const parts = (v: string) => {
    const [n, rc] = v.split('rc');
    return [...n.split('.').map(Number), rc ? Number(rc) : Number.MAX_SAFE_INTEGER];
  };
  const x = parts(a),
    y = parts(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export function offers(index: Catalog, active: RpeBuild, filter: RpeChannel, base = BUNDLED) {
  const ranks = { verified: 0, upstream: 1, preview: 2 };
  return index.entries
    .filter(
      (r) =>
        r.base === base.sha256 &&
        r.sha256 !== active.sha256 &&
        r.sha256 !== base.sha256 &&
        r.revision !== base.revision &&
        newer(r.version, base.version) &&
        newer(r.version, active.version) &&
        ranks[r.track] <= ranks[filter]
    )
    .sort((a, b) => (newer(a.version, b.version) ? -1 : 1));
}

export function releaseURL(build: Release) {
  const tag = version.parse(build.version);
  return `https://github.com/Audrey-cn/rpe-harness/releases/download/v${tag}/rpe_harness-${tag}-py3-none-any.whl`;
}

export function verifyWheel(build: Release, bytes: Buffer) {
  if (bytes.length !== build.size || hash(bytes) !== build.sha256)
    throw new ComponentFailure('untrusted');
}

// No credentials, cookies, or renderer-controlled URLs. Verify signed bytes independently of transport.
export async function downloadComponent(
  url: string,
  limit: number,
  progress?: (n: number) => void
) {
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(progress ? 90000 : 20000),
      headers: { 'User-Agent': 'Oria-RPE-Component' },
    });
    if (!response.ok || !response.body || !response.url.startsWith('https:')) throw new Error();
    if (Number(response.headers.get('content-length')) > limit)
      throw new ComponentFailure('untrusted');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new ComponentFailure('untrusted');
      }
      chunks.push(Buffer.from(value));
      progress?.(Math.floor((total * 100) / limit));
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof ComponentFailure) throw error;
    throw new ComponentFailure('offline');
  }
}
