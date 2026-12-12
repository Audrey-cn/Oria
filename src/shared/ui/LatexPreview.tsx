import { useState, useCallback } from 'react';
import { FileText, Loader2, AlertTriangle, CheckCircle, ExternalLink } from 'lucide-react';

interface LatexPreviewProps {
  source: string;
  language?: 'en' | 'zh';
}

type CompileStatus = 'idle' | 'compiling' | 'success' | 'error';

const labels = {
  en: {
    compile: 'Compile',
    compiling: 'Compiling...',
    success: 'Compiled successfully',
    errors: 'Compilation errors',
    openPdf: 'Open PDF',
    openPdfFailed: 'Could not open the PDF.',
    line: 'Line',
  },
  zh: {
    compile: '编译',
    compiling: '编译中...',
    success: '编译成功',
    errors: '编译错误',
    openPdf: '打开 PDF',
    openPdfFailed: '无法打开 PDF。',
    line: '行',
  },
};

export function LatexPreview({ source, language = 'en' }: LatexPreviewProps) {
  const [status, setStatus] = useState<CompileStatus>('idle');
  const [pdfPath, setPdfPath] = useState<string | null>(null);
  const [errors, setErrors] = useState<Array<{ line: number; message: string }>>([]);
  const [warnings, setWarnings] = useState<Array<{ line: number; message: string }>>([]);
  const [openError, setOpenError] = useState('');
  const t = labels[language] ?? labels.en;

  const handleCompile = useCallback(async () => {
    setStatus('compiling');
    setErrors([]);
    setWarnings([]);
    setPdfPath(null);
    setOpenError('');

    try {
      const result = await window.electronAPI?.latex?.compile(source);
      if (result) {
        setErrors(result.errors ?? []);
        setWarnings(result.warnings ?? []);
        if (result.success) {
          setStatus('success');
          setPdfPath(result.pdfPath);
        } else {
          setStatus('error');
        }
      } else {
        setStatus('error');
        setErrors([
          { line: 0, message: 'LaTeX compilation is only available in the desktop app.' },
        ]);
      }
    } catch {
      setStatus('error');
      setErrors([{ line: 0, message: 'Failed to compile LaTeX source.' }]);
    }
  }, [source]);

  const handleOpenPdf = useCallback(async () => {
    if (!pdfPath) return;
    setOpenError('');
    try {
      const result = await window.electronAPI?.openFilePath?.(pdfPath);
      if (!result?.ok) setOpenError(result?.error || t.openPdfFailed);
    } catch {
      setOpenError(t.openPdfFailed);
    }
  }, [pdfPath, t.openPdfFailed]);

  return (
    <div className="rounded-lg border border-border bg-panel">
      <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-medium text-text-300">
          <FileText size={14} />
          LaTeX
        </div>
        <div className="flex items-center gap-2">
          {status === 'compiling' && (
            <span className="flex items-center gap-1.5 text-xs text-text-400">
              <Loader2 size={12} className="animate-spin" />
              {t.compiling}
            </span>
          )}
          {status === 'success' && (
            <span className="flex items-center gap-1.5 text-xs text-green-500">
              <CheckCircle size={12} />
              {t.success}
            </span>
          )}
          {status === 'error' && (
            <span className="flex items-center gap-1.5 text-xs text-red-400">
              <AlertTriangle size={12} />
              {t.errors}
            </span>
          )}
          <button
            type="button"
            onClick={handleCompile}
            disabled={status === 'compiling'}
            className="rounded-md bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent/20 disabled:opacity-50"
          >
            {status === 'compiling' ? t.compiling : t.compile}
          </button>
          {status === 'success' && pdfPath && (
            <button
              type="button"
              onClick={handleOpenPdf}
              className="flex items-center gap-1 rounded-md bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent/20"
            >
              <ExternalLink size={12} />
              {t.openPdf}
            </button>
          )}
        </div>
      </div>
      {openError && (
        <p role="alert" className="px-3 py-2 text-xs text-danger">
          {openError}
        </p>
      )}
      <pre className="max-h-64 overflow-auto p-3 text-xs leading-5 text-text-300">
        <code>{source}</code>
      </pre>
      {errors.length > 0 && (
        <div className="border-t border-border-subtle px-3 py-2">
          <div className="mb-1 text-xs font-medium text-red-400">{t.errors}</div>
          <ul className="space-y-1">
            {errors.map((err, i) => (
              <li key={i} className="text-xs text-text-400">
                {err.line > 0 && (
                  <span className="text-text-500">
                    {t.line} {err.line}:{' '}
                  </span>
                )}
                {err.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="border-t border-border-subtle px-3 py-2">
          <div className="mb-1 text-xs font-medium text-yellow-500">Warnings</div>
          <ul className="space-y-1">
            {warnings.map((w, i) => (
              <li key={i} className="text-xs text-text-400">
                {w.line > 0 && (
                  <span className="text-text-500">
                    {t.line} {w.line}:{' '}
                  </span>
                )}
                {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
