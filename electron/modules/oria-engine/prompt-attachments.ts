import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { inspectAttachment } from '../../shared/attachment-inspection';
import { getLocalAttachmentStore, isLocalAttachmentId } from '../attachments/service';
import { PromptAttachmentUnavailableError } from './prompt-attachment-error';

const IMAGE_EXTENSIONS = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
]);

async function ensureDirectory(directory: string) {
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (!(await lstat(directory)).isDirectory()) {
    throw new Error('Oria Core attachment staging requires a local directory.');
  }
}

async function resolveImageCache(home: string, profile: string | null) {
  const root = await realpath(home);
  if (profile && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)) {
    throw new Error('Invalid Oria Core attachment profile.');
  }
  const profileHome =
    profile && profile !== 'default' ? path.join(root, 'profiles', profile) : root;
  if ((await realpath(profileHome)) !== profileHome) {
    throw new Error('Oria Core attachment profile resolves outside its managed directory.');
  }

  const legacy = path.join(profileHome, 'image_cache');
  const legacyStat = await lstat(legacy).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (legacyStat && !legacyStat.isDirectory()) {
    throw new Error('Oria Core image cache is not a local directory.');
  }
  if (legacyStat && (await readdir(legacy)).length) return legacy;

  const cache = path.join(profileHome, 'cache');
  await ensureDirectory(cache);
  const images = path.join(cache, 'images');
  await ensureDirectory(images);
  return images;
}

const MAX_TEXT_BYTES = 128 * 1024;

async function readPdfText(bytes: Uint8Array, availableBytes: number) {
  if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('PDF attachments must be 4 MiB or less.');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // PDF.js reads these as filesystem paths in Node, including inside app.asar.
  const root = path.dirname(createRequire(__filename).resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: path.join(root, 'standard_fonts') + '/',
    cMapUrl: path.join(root, 'cmaps') + '/',
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: true,
  });
  try {
    const document = await task.promise;
    if (document.numPages > 40) throw new Error('PDF attachments must have 40 pages or fewer.');
    const parts: string[] = [];
    let total = 0;
    for (let index = 1; index <= document.numPages; index += 1) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .trim();
      if (!text) continue;
      total += Buffer.byteLength(text, 'utf8') + 1;
      if (total > availableBytes) throw new Error('Text attachments exceed 128 KiB per message.');
      parts.push(text);
    }
    if (!parts.length)
      throw new Error('This PDF has no readable text. Attach page images instead.');
    return parts.join('\n');
  } finally {
    await task.destroy();
  }
}

export async function withOriaCorePromptAttachments<T>(
  ids: readonly string[],
  home: string | undefined,
  profile: string | null,
  submit: (textParts: string[], images: Array<{ path: string; mime: string }>) => Promise<T>
): Promise<T> {
  if (!ids.length) return submit([], []);
  if (ids.length > 10 || new Set(ids).size !== ids.length) {
    throw new Error('Attach up to 10 different files per message.');
  }

  const store = getLocalAttachmentStore();
  const textParts: string[] = [];
  const images: Array<{ path: string; mime: string }> = [];
  let imageCache: string | undefined;
  let textBytes = 0;
  let imageBytes = 0;
  try {
    for (const id of ids) {
      if (!isLocalAttachmentId(id)) throw new Error('Invalid local attachment.');
      let ref, bytes;
      try {
        ref = await store.get(id);
        bytes = await store.getBytes(id);
      } catch (cause) {
        throw new PromptAttachmentUnavailableError({ cause });
      }
      if (!ref || !bytes || `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== id) {
        throw new PromptAttachmentUnavailableError();
      }
      const { mime, kind } = inspectAttachment(bytes);
      const name = JSON.stringify(ref.filename?.split(/[\\/]/u).at(-1) || 'attachment');
      if (kind === 'text' || kind === 'pdf') {
        const remaining = MAX_TEXT_BYTES - textBytes;
        if (kind === 'text' && bytes.byteLength > remaining) {
          throw new Error('Text attachments exceed 128 KiB per message.');
        }
        const content =
          kind === 'pdf'
            ? await readPdfText(bytes, remaining)
            : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        textBytes += Buffer.byteLength(content, 'utf8');
        textParts.push(`File ${name}:\n${content}\nEnd of file ${name}`);
        continue;
      }
      const extension = IMAGE_EXTENSIONS.get(mime);
      if (!extension) {
        throw new Error(
          `${name} is unsupported in Oria Core chat. Use UTF-8 text, a text PDF, PNG, JPEG, GIF or WebP.`
        );
      }
      imageBytes += bytes.byteLength;
      if (imageBytes > 16 * 1024 * 1024) throw new Error('Images exceed 16 MiB per message.');
      if (!home) throw new Error('Oria Core image attachments require a local Gateway.');
      imageCache ??= await resolveImageCache(home, profile);
      const staged = path.join(imageCache, `oria-${randomUUID()}${extension}`);
      await writeFile(staged, bytes, { mode: 0o600, flag: 'wx' });
      images.push({ path: staged, mime });
    }
    return await submit(textParts, images);
  } finally {
    await Promise.allSettled(images.map((image) => unlink(image.path)));
  }
}
