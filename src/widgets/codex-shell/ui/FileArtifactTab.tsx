import { Check, Copy, ExternalLink, FileText, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { copyText } from '../../../shared/utils';

interface FileArtifactTabProps {
  language: 'zh' | 'en';
  path: string;
}

const copy = {
  zh: {
    eyebrow: '文件产物',
    path: '完整路径',
    open: '打开文件',
    reveal: '在文件夹中显示',
    copyPath: '复制路径',
    copied: '已复制',
  },
  en: {
    eyebrow: 'File artifact',
    path: 'Full path',
    open: 'Open file',
    reveal: 'Show in folder',
    copyPath: 'Copy path',
    copied: 'Copied',
  },
};

export function FileArtifactTab({ language, path }: FileArtifactTabProps) {
  const t = copy[language];
  const [copied, setCopied] = useState(false);
  const name = path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || path;

  const handleCopy = async () => {
    if (!(await copyText(path))) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className="h-full min-h-0 overflow-auto p-4"
      data-file-artifact-details
      data-file-path={path}
    >
      <section className="rounded-xl border border-border-subtle bg-[hsl(var(--z6)/0.025)] p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-control text-text-400">
            <FileText size={24} />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-500">
              {t.eyebrow}
            </div>
            <h2 className="mt-1 break-all text-sm font-medium text-text-100">{name}</h2>
          </div>
        </div>

        <div className="mt-4 text-[11px] text-text-500">{t.path}</div>
        <div className="mt-1 break-all rounded-lg border border-border-subtle bg-control px-3 py-2 font-mono text-[12px] leading-5 text-text-200">
          {path}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void window.electronAPI?.openFilePath?.(path)}
            className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
          >
            <ExternalLink size={14} />
            {t.open}
          </button>
          <button
            type="button"
            onClick={() => void window.electronAPI?.showItemInFolder?.(path)}
            className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
          >
            <FolderOpen size={14} />
            {t.reveal}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-text-400 hover:bg-control-hover hover:text-text-200"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? t.copied : t.copyPath}
          </button>
        </div>
      </section>
    </div>
  );
}
