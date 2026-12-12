import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { Button, Modal } from '../../../shared/ui';

export type ConnectorToolRiskHint = 'read' | 'write' | 'network' | 'exec';

export interface ConnectorAuditDeclaredTool {
  name: string;
  description?: string;
  riskHint: ConnectorToolRiskHint;
}

export interface ConnectorInstallAuditPreview {
  connectorId: string;
  name: string;
  transport: 'stdio' | 'http' | 'sse' | 'unknown';
  requiredEnvKeys: string[];
  commandOrUrl?: string;
  declaredTools: ConnectorAuditDeclaredTool[];
  warnings: string[];
}

export interface ConnectorInstallAuditModalProps {
  open: boolean;
  preview: ConnectorInstallAuditPreview | null;
  auditStatus?: 'verified' | 'partial' | 'failed';
  auditError?: string;
  initialDisabledTools?: readonly string[];
  language: 'zh' | 'en';
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (disabledTools: string[]) => void | Promise<void>;
}

const RISK_STYLES: Record<ConnectorToolRiskHint, { zh: string; en: string; className: string }> = {
  read: {
    zh: '只读',
    en: 'Read',
    className: 'border-border-subtle bg-control text-text-300',
  },
  write: {
    zh: '写入',
    en: 'Write',
    className: 'border-warning/35 bg-warning/10 text-warning',
  },
  network: {
    zh: '联网',
    en: 'Network',
    className: 'border-info/35 bg-info/10 text-info',
  },
  exec: {
    zh: '执行',
    en: 'Exec',
    className: 'border-danger/35 bg-danger/10 text-danger',
  },
};

const EMPTY_DISABLED_TOOLS: readonly string[] = [];

export function ConnectorInstallAuditModal({
  open,
  preview,
  auditStatus = 'verified',
  auditError,
  initialDisabledTools = EMPTY_DISABLED_TOOLS,
  language,
  busy = false,
  onCancel,
  onConfirm,
}: ConnectorInstallAuditModalProps) {
  const zh = language === 'zh';
  const [disabledSet, setDisabledSet] = useState<Set<string>>(() => new Set(initialDisabledTools));

  useEffect(() => {
    if (!open || !preview) return;
    setDisabledSet(new Set(initialDisabledTools));
  }, [open, preview, initialDisabledTools]);

  const declaredTools = useMemo(() => preview?.declaredTools ?? [], [preview]);
  const enabledCount = useMemo(
    () => declaredTools.filter((tool) => !disabledSet.has(tool.name)).length,
    [declaredTools, disabledSet]
  );

  if (!open || !preview) return null;

  const toggleTool = (toolName: string) => {
    setDisabledSet((prev) => {
      const next = new Set(prev);
      if (next.has(toolName)) {
        next.delete(toolName);
      } else {
        next.add(toolName);
      }
      return next;
    });
  };

  return (
    <Modal
      isOpen={open}
      onClose={onCancel}
      title={zh ? `安装前权限审查 · ${preview.name}` : `Pre-Install Audit · ${preview.name}`}
      size="md"
    >
      <div className="flex flex-col gap-4 text-sm text-text-200" data-connector-install-audit>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-control/60 px-3 py-2 text-xs">
          <ShieldCheck size={15} className="shrink-0 text-text-300" aria-hidden="true" />
          <span className="font-medium text-text-100">{preview.connectorId}</span>
          <span className="rounded-full border border-border-subtle bg-panel px-2 py-0.5 text-[11px] uppercase text-text-300">
            {preview.transport}
          </span>
          {preview.commandOrUrl && (
            <code className="truncate text-[11px] text-text-400">{preview.commandOrUrl}</code>
          )}
        </div>

        {auditStatus === 'failed' && (
          <div
            role="alert"
            data-connector-audit-error
            className="flex flex-col gap-1 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                {zh
                  ? '无法读取完整权限清单，切勿视为无需授权'
                  : 'Could not verify full permission manifest — do not assume zero permissions'}
              </span>
            </div>
            {auditError ? <p className="text-[11px] opacity-90">{auditError}</p> : null}
          </div>
        )}

        {auditStatus === 'partial' && (
          <div
            role="status"
            data-connector-audit-partial
            className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            {zh
              ? '目录未提供静态启动命令或端点地址，仅展示已知元数据；安装时请核对实际命令/URL。'
              : 'Catalog entry omits static command/URL; showing declared metadata only.'}
          </div>
        )}

        {preview.warnings.length > 0 && (
          <div
            role="alert"
            className="flex flex-col gap-1 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{zh ? '安全提示' : 'Security notes'}</span>
            </div>
            <ul className="list-disc space-y-0.5 pl-4">
              {preview.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <div className="mb-1.5 text-xs font-medium text-text-300">
            {zh ? '声明的环境变量（仅展示变量名）' : 'Declared environment variables (names only)'}
          </div>
          {preview.requiredEnvKeys.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {preview.requiredEnvKeys.map((key) => (
                <code
                  key={key}
                  className="rounded border border-border-subtle bg-control px-2 py-0.5 text-[11px] text-text-200"
                >
                  {key}
                </code>
              ))}
            </div>
          ) : auditStatus === 'failed' ? (
            <p className="text-xs text-danger">
              {zh
                ? '环境变量声明读取失败（未知）'
                : 'Environment variable requirements unknown (preview failed)'}
            </p>
          ) : (
            <p className="text-xs text-text-400">
              {zh ? '无需额外环境变量' : 'No environment variables required'}
            </p>
          )}
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-medium text-text-300">
              {zh ? '单工具裁剪开关' : 'Per-tool allowlist'}
            </span>
            <span className="text-text-400" data-connector-enabled-count>
              {zh
                ? `已启用 ${enabledCount} / ${declaredTools.length} 项工具`
                : `${enabledCount} / ${declaredTools.length} tools enabled`}
            </span>
          </div>
          {declaredTools.length > 0 ? (
            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
              {declaredTools.map((tool) => {
                const enabled = !disabledSet.has(tool.name);
                const risk = RISK_STYLES[tool.riskHint];
                return (
                  <label
                    key={tool.name}
                    className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-border-subtle bg-control/40 px-3 py-2 transition-colors hover:bg-control"
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={() => toggleTool(tool.name)}
                        aria-label={tool.name}
                        className="mt-0.5 cursor-pointer"
                      />
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-medium text-text-100">
                          {tool.name}
                        </div>
                        {tool.description && (
                          <p className="mt-0.5 text-[11px] text-text-400">{tool.description}</p>
                        )}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${risk.className}`}
                    >
                      {zh ? risk.zh : risk.en}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-text-400">
              {zh ? '该扩展未预声明静态工具列表' : 'No static tools declared in manifest'}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void onConfirm([...disabledSet].sort())}
          >
            {zh ? '确认并应用权限' : 'Confirm & Apply'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
