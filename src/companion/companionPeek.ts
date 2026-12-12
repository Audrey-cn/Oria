import { useEffect, useState } from 'react';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { COMPANION_IMAGE_DATA_URL_LIMIT } from '../../electron/shared/companion';
import { pdfResources } from '../shared/lib/pdfResources';

export type PeekArtifact = {
  title: string;
  kind: 'text' | 'image' | 'pdf' | 'tabular' | 'code';
  facts?: { summary: string; detail?: string; badge?: string };
  snippet: string;
  content: string;
  imageDataUrl?: string;
  truncated?: boolean;
};
export const QUIET_KEY = 'oria.companion.quietMode';

export function isEnglishUi(): boolean {
  for (const key of ['oria-settings', 'new-cc-settings']) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '{}');
      if (typeof stored.language === 'string')
        return stored.language.toLowerCase().startsWith('en');
    } catch {
      // Try the other settings key.
    }
  }
  return (
    typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('en')
  );
}

export function useEnglishUi(): boolean {
  const [english, setEnglish] = useState(isEnglishUi);
  useEffect(() => {
    const update = () => setEnglish(isEnglishUi());
    window.addEventListener('storage', update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    return () => {
      window.removeEventListener('storage', update);
      observer.disconnect();
    };
  }, []);
  return english;
}

export function useQuietMode() {
  const [quiet, setQuiet] = useState(() => localStorage.getItem(QUIET_KEY) === 'true');
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === QUIET_KEY) setQuiet(event.newValue === 'true');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (api?.surface === 'companion') void api.setQuietMode?.(quiet).catch(() => {});
  }, [quiet]);
  const toggle = () => {
    const next = !quiet;
    localStorage.setItem(QUIET_KEY, String(next));
    setQuiet(next);
  };
  return [quiet, toggle] as const;
}

function readFile(file: Blob, mode: 'text' | 'dataURL'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error);
    if (mode === 'text') reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
}
function fileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// Count logical records, including quoted delimiters and embedded newlines.
function tableDimensions(text: string, delimiter: string): [number, number] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      row.push(cell);
      cell = '';
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return [Math.max(0, rows.length - 1), rows[0]?.length ?? 0];
}

export async function extractPeek(data: DataTransfer): Promise<PeekArtifact | null> {
  const file = data.files?.[0];
  if (!file) {
    const raw = data.getData('text/plain').trim();
    const content = raw.slice(0, 4000);
    return content
      ? {
          title: isEnglishUi() ? 'Selected text' : '选中的文字',
          kind: 'text',
          truncated: raw.length > content.length,
          content,
          snippet: content.slice(0, 600),
        }
      : null;
  }
  const title = file.name.slice(0, 240);
  const en = isEnglishUi();
  const size = fileSize(file.size);
  const facts = (summary: string) => ({
    summary,
    badge: en ? '0-token local probe' : '0-token 本地探测',
  });
  if (file.type.startsWith('image/')) {
    if (file.size > Math.floor(((COMPANION_IMAGE_DATA_URL_LIMIT - 256) * 3) / 4))
      throw new Error(
        isEnglishUi() ? 'Image is too large. Choose a smaller image.' : '图片过大，请选择较小的图片'
      );
    const imageDataUrl = await readFile(file, 'dataURL');
    if (imageDataUrl.length > COMPANION_IMAGE_DATA_URL_LIMIT)
      throw new Error(
        isEnglishUi() ? 'Image is too large. Choose a smaller image.' : '图片过大，请选择较小的图片'
      );
    return { title, kind: 'image', snippet: '', content: '', imageDataUrl, facts: facts(size) };
  }
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    if (file.size > 10_000_000)
      throw new Error(
        isEnglishUi() ? 'PDF is too large. Choose a smaller file.' : 'PDF 过大，请选择较小的文件'
      );
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    const task = pdfjs.getDocument({
      ...pdfResources(),
      data: new Uint8Array(await file.arrayBuffer()),
    });
    try {
      const pdf = await task.promise;
      let content = '';
      for (
        let pageNumber = 1;
        pageNumber <= Math.min(pdf.numPages, 20) && content.length < 4000;
        pageNumber++
      ) {
        const page = await pdf.getPage(pageNumber);
        const text = await page.getTextContent();
        content += text.items.map((item) => ('str' in item ? item.str : '')).join(' ') + '\n';
        page.cleanup();
      }
      const truncated = pdf.numPages > 20 || content.length >= 4000;
      content = content.trim().slice(0, 4000);
      return {
        title,
        kind: 'pdf',
        truncated,
        facts: facts(`${pdf.numPages} ${en ? 'pages' : '页'} · ${size}`),
        content,
        snippet:
          content.slice(0, 600) ||
          (isEnglishUi()
            ? 'Could not extract text. Try a screenshot.'
            : '未能提取文字，请尝试截图'),
      };
    } finally {
      await task.destroy();
    }
  }
  if (
    !/\.(txt|md|json|log|[cm]?[jt]sx?|py|css|html|xml|csv|tsv|ya?ml|sh)$/i.test(file.name) &&
    !file.type.startsWith('text/')
  )
    throw new Error(isEnglishUi() ? 'This file type is not supported yet.' : '暂不支持此文件类型');
  const raw = (await readFile(file, 'text')).replace(/\0/g, '');
  const content = raw.trim().slice(0, 4000);
  let summary: string;
  let kind: PeekArtifact['kind'] = 'text';
  if (/\.(csv|tsv)$/i.test(file.name)) {
    kind = 'tabular';
    const [rows, cols] = tableDimensions(raw, /\.tsv$/i.test(file.name) ? '\t' : ',');
    summary = en ? `${rows} rows · ${cols} cols · ${size}` : `${rows} 行 · ${cols} 列 · ${size}`;
  } else if (/\.json$/i.test(file.name)) {
    kind = 'code';
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value))
        summary = en ? `${value.length} items · ${size}` : `${value.length} 项 · ${size}`;
      else if (value && typeof value === 'object') {
        const count = Object.keys(value).length;
        summary = en ? `${count} keys · ${size}` : `${count} 个键 · ${size}`;
      } else summary = size;
    } catch {
      summary = size;
    }
  } else {
    if (/\.([cm]?[jt]sx?|py|css|html|xml|ya?ml|sh)$/i.test(file.name)) kind = 'code';
    const lines = raw ? raw.split(/\r\n|\r|\n/).length - (/\r$|\n$/.test(raw) ? 1 : 0) : 0;
    summary = en ? `${lines} lines · ${size}` : `${lines} 行 · ${size}`;
  }
  return {
    title,
    kind,
    content,
    truncated: raw.trim().length > content.length,
    snippet: content.slice(0, 600),
    facts: facts(summary),
  };
}

export type CompanionPendingDrop = {
  artifact?: PeekArtifact;
  file?: { title: string; path?: string };
};

/** Parses a dropped payload; unsupported file types still come through as name/path context. */
export async function readDroppedFile(data: DataTransfer): Promise<CompanionPendingDrop | null> {
  const file = data.files?.[0];
  if (!file) {
    const artifact = await extractPeek(data);
    return artifact ? { artifact } : null;
  }
  const meta = { title: file.name, path: (file as File & { path?: string }).path };
  try {
    const artifact = await extractPeek(data);
    return artifact ? { artifact, file: artifact.imageDataUrl ? undefined : meta } : { file: meta };
  } catch {
    return { file: meta };
  }
}
