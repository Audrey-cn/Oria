import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { Eye, FolderOpen } from 'lucide-react';
import { useState, type FormEvent } from 'react';

/** Empty file preview, separate from the browser's URL launcher. */
export function PreviewLauncher({
  language,
  onOpen,
  onShowFiles,
}: {
  language: 'zh' | 'en';
  onOpen(path: string): Promise<void>;
  onShowFiles(): void;
}) {
  const [path, setPath] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zh = language === 'zh';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!path.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      await onOpen(path.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <div
      data-oria-core-file-preview-launcher
      className="flex h-full flex-col items-center justify-center gap-4 px-5 text-text-400"
    >
      <Eye size={22} aria-hidden="true" />
      <p className="text-sm">{zh ? '在工作区中预览文件' : 'Preview a workspace file'}</p>
      <form onSubmit={submit} className="flex w-full max-w-sm gap-2">
        <input
          aria-label={zh ? '文件路径' : 'File path'}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder={zh ? '输入项目内的文件路径' : 'Enter a project file path'}
          className="min-w-0 flex-1 rounded-md border border-border-subtle bg-control px-2 py-1.5 text-xs text-text-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
        />
        <button
          type="submit"
          disabled={!path.trim() || pending}
          className="rounded-md bg-control px-3 py-1.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
        >
          {zh ? '打开' : 'Open'}
        </button>
      </form>
      <button
        type="button"
        onClick={onShowFiles}
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-control-hover hover:text-text-200"
      >
        <FolderOpen size={14} aria-hidden="true" />
        {zh ? '浏览项目文件' : 'Browse project files'}
      </button>
      {error ? (
        <p role="alert" className="max-w-full text-xs text-danger [overflow-wrap:anywhere]">
          {formatOriaCoreComposerError(error, language)}
        </p>
      ) : null}
    </div>
  );
}
