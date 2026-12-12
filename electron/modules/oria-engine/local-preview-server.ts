import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const HOST = '127.0.0.1';
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

interface PreviewAccess {
  root: string;
  exactFile: string | null;
}

const previews = new Map<string, PreviewAccess>();
let generation = 0;
let listener: Promise<{ server: ReturnType<typeof createServer>; port: number }> | undefined;

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function servePreview(req: IncomingMessage, res: ServerResponse, port: number) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.writeHead(405).end();
    return;
  }

  // Use the raw request path so URL parsing cannot silently normalize dot segments.
  const [, token = '', ...encoded] = (req.url ?? '').split('?', 1)[0].split('/');
  const access =
    req.url?.startsWith('/') && req.headers.host === `${HOST}:${port}`
      ? previews.get(token)
      : undefined;
  if (!access || !encoded.length) {
    res.writeHead(404).end();
    return;
  }

  const parts = encoded.map((segment) => decodeURIComponent(segment));
  if (
    parts.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('\0') ||
        /[/\\:]/.test(segment)
    )
  ) {
    res.writeHead(404).end();
    return;
  }
  const requested = path.resolve(access.root, ...parts);
  if (!isInside(access.root, requested) || (access.exactFile && requested !== access.exactFile)) {
    res.writeHead(404).end();
    return;
  }

  const file = await realpath(requested);
  if (
    (await realpath(access.root)) !== access.root ||
    !isInside(access.root, file) ||
    (access.exactFile && file !== access.exactFile)
  ) {
    res.writeHead(404).end();
    return;
  }

  const identity = await lstat(file);
  if (!identity.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.dev !== identity.dev ||
      info.ino !== identity.ino ||
      (await realpath(file)) !== file
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(requested).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
    });
    if (req.method === 'HEAD' || !info.size) {
      res.end();
      return;
    }
    await pipeline(handle.createReadStream({ autoClose: false, end: info.size - 1 }), res);
  } finally {
    await handle.close();
  }
}

function getListener() {
  if (listener) return listener;
  const startup = new Promise<{ server: ReturnType<typeof createServer>; port: number }>(
    (resolve, reject) => {
      let port = 0;
      const server = createServer((req, res) => {
        void servePreview(req, res, port).catch(() => {
          if (res.headersSent) res.destroy();
          else res.writeHead(404).end();
        });
      });
      server.once('error', reject);
      server.listen(0, HOST, () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          server.close();
          reject(new Error('Local browser preview could not start.'));
          return;
        }
        port = address.port;
        server.unref();
        resolve({ server, port });
      });
    }
  );
  listener = startup;
  void startup.catch(() => {
    if (listener === startup) listener = undefined;
  });
  return startup;
}

export async function registerAuthorizedLocalBrowserPreview({
  filePath,
  allowedRoot,
}: {
  filePath: string;
  allowedRoot: string | null;
}): Promise<string> {
  const currentGeneration = generation;
  const [file, root] = await Promise.all([
    realpath(filePath),
    realpath(allowedRoot ?? path.dirname(filePath)),
  ]);
  if (file !== filePath || !isInside(root, file) || !(await lstat(file)).isFile()) {
    throw new Error('Local browser preview file is outside its authorized boundary.');
  }
  if (generation !== currentGeneration) throw new Error('Local browser preview is shutting down.');
  const startup = getListener();
  const { port } = await startup;
  if (listener !== startup) throw new Error('Local browser preview is shutting down.');
  const token = randomBytes(32).toString('hex');
  const relative = path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
  previews.set(token, { root, exactFile: allowedRoot === null ? file : null });
  return `http://${HOST}:${port}/${token}/${relative}`;
}

export async function closeLocalBrowserPreviewServer(): Promise<void> {
  generation++;
  const closing = listener;
  listener = undefined;
  previews.clear();
  const active = await closing?.catch(() => undefined);
  if (!active) return;
  await new Promise<void>((resolve) => {
    active.server.close(() => resolve());
    active.server.closeAllConnections();
  });
}
