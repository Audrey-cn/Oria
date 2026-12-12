import { useId } from 'react';
import { fileExtensionOf, isCodeFileExtension } from '../lib/artifactPreviewKind';
import './FileTypeIcon.css';

const glyphs = {
  html: 'm7.5 9.5-2 2 2 2m5-4 2 2-2 2m-1.7-5-1.6 6',
  markdown: 'M5.5 14v-4l2 2 2-2v4m3.5-4v4m-1.5-1.5L13 14l1.5-1.5',
  table: 'M6 8.5h8v6.5H6zm0 3.25h8m-4-3.25V15',
  python:
    'M6.5 11.5V9.7a1.2 1.2 0 0 1 1.2-1.2h3.1a1.2 1.2 0 0 1 1.2 1.2v1.8h-5.5zm7 0v1.8a1.2 1.2 0 0 1-1.2 1.2H9.2A1.2 1.2 0 0 1 8 13.3v-1.8h5.5z',
  typescript: 'M5.75 9.5h4m-2 0v5m6.5-5h-2a1.25 1.25 0 0 0 0 2.5h.75a1.25 1.25 0 0 1 0 2.5h-2',
  javascript:
    'M9 9.5v3.75a1.25 1.25 0 0 1-2.5 0m7.75-3.75h-2a1.25 1.25 0 0 0 0 2.5H13a1.25 1.25 0 0 1 0 2.5h-2',
  json: 'M8 8.5H7.5a1 1 0 0 0-1 1V11l-1 1 1 1v1.5a1 1 0 0 0 1 1H8m4-7h.5a1 1 0 0 1 1 1V11l1 1-1 1v1.5a1 1 0 0 1-1 1H12',
  pdf: 'M6 14.5c2.3-1.7 3.8-4.2 4.3-6.5.2 2.5 1.5 4.5 3.7 5.3-3.1-.9-5.7-.7-8 1.2Z',
  image: 'M5.75 8.5h8.5v6.5h-8.5zm0 5 2.5-2.25 2.5 2 1.65-1.5 1.85 1.75m-2.3-3h.05',
  archive: 'M9 7.5h2m-3 2h2m-1 2h2m-2.5 2h3v2h-3z',
  code: 'm7.75 9-2.5 2.5L7.75 14m4.5-5 2.5 2.5-2.5 2.5m-1.5-6-1.5 7',
  audio:
    'M8 14.25V9l5-1v5m-5 .5c-2.5-1-3.5 2-1 2 .6 0 1-.45 1-1m5-1.5c-2.5-1-3.5 2-1 2 .6 0 1-.45 1-1',
  video: 'M6 9h5.5v5H6zm5.5 1.5 2.75-1.25v4.5l-2.75-1.25',
  plan: 'm5.5 10 1 1 1.5-2m1.5 1.5H14m-8.5 3 1 1 1.5-2m1.5 1.5H14',
  document: 'M6.5 9.5h7m-7 2.5h7m-7 2.5H11',
} as const;

type FileIconKind = keyof typeof glyphs;

const fileKinds: Partial<Record<string, FileIconKind>> = {
  html: 'html',
  htm: 'html',
  md: 'markdown',
  mdx: 'markdown',
  csv: 'table',
  tsv: 'table',
  xls: 'table',
  xlsx: 'table',
  ods: 'table',
  zip: 'archive',
  gz: 'archive',
  tgz: 'archive',
  tar: 'archive',
  bz2: 'archive',
  rar: 'archive',
  '7z': 'archive',
  xz: 'archive',
  mp3: 'audio',
  wav: 'audio',
  flac: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  aac: 'audio',
  mp4: 'video',
  mov: 'video',
  avi: 'video',
  mkv: 'video',
  webm: 'video',
  txt: 'document',
  log: 'document',
  rb: 'code',
  cs: 'code',
  py: 'python',
  pyw: 'python',
  ts: 'typescript',
  tsx: 'typescript',
  cts: 'typescript',
  mts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  cjs: 'javascript',
  mjs: 'javascript',
  json: 'json',
  jsonl: 'json',
  jsonc: 'json',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  tiff: 'image',
  tif: 'image',
};

export function FileTypeIcon({
  path,
  kind,
  size = 16,
}: {
  path?: string;
  kind?: FileIconKind;
  size?: number;
}) {
  const id = useId();
  const extension = path ? fileExtensionOf(path) : undefined;
  const type =
    kind ??
    (extension && Object.hasOwn(fileKinds, extension) ? fileKinds[extension] : undefined) ??
    (extension && isCodeFileExtension(extension) ? 'code' : 'document');

  return (
    <svg
      className="ncc-file-type-icon"
      data-file-type-icon={type}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={id} x1="4" y1="2" x2="15" y2="18" gradientUnits="userSpaceOnUse">
          <stop stopColor="currentColor" stopOpacity=".23" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".05" />
        </linearGradient>
      </defs>
      <path
        d="M5 1.75h6.5l4.75 4.75v10A1.75 1.75 0 0 1 14.5 18.25H5a1.75 1.75 0 0 1-1.75-1.75v-13A1.75 1.75 0 0 1 5 1.75Z"
        fill={`url(#${id})`}
        stroke="currentColor"
        strokeOpacity=".72"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M11.5 1.75v3.5c0 .7.55 1.25 1.25 1.25h3.5Z" fill="currentColor" opacity=".36" />
      <path
        d={glyphs[type]}
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
