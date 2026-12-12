import { useState } from 'react';
import { FolderOpen, Globe, ShieldCheck, Terminal } from 'lucide-react';

import type { AppSettings } from '../../../types';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import Modal from '../../../shared/ui/Modal';

// 镜像自 Codex v26.818.41509 · 文案逐字转录（zh: zh-CN-BQr_ouOR.js / en: app-initial-DwVrCWuo.js defaultMessage）
// composer.mode.agentMode.fullAccessConfirm 完全访问开启确认对话框（C2-1，Codex LWc 镜像）：
// 结构 = 无关闭按钮（showDialogClose:!1 → Modal showClose=false）+ 体内标题行（ShieldCheck + 警告标题）
// + 描述段 → 能力清单盒（RWc 逐类名镜像：rounded-2xl bg-text/5 px-4 py-3 + 行 border-b border-border/70）+
// 风险段（riskDescriptionByModel 的 ICU isCyberModel 按非 cyber 分支静态化 + <link> 分段，同 C1-3 警告条先例）
// + footer（goBack 次级 + turnOnButton danger 提交，Codex aX color secondary/danger size large）。
// 去品牌：warningDescription 按 codeMode 变体取形、按镜像契约 §6.3 删主语（C1-3 警告条先例）。
// R3 语义等价：能力图标（Codex 品牌图标集 → lucide）、色彩 token（text-codex-description→text-text-400、
// bg-text/5→bg-control/60、text-default→text-text-100）、面板 chrome（rounded-3xl/ring/backdrop → Oria Modal）。
// cyber 模型变体（cyberModelWarningTitle/cyberModelRiskDescription）Oria 无对应域 → 待开发；
// <link> 点击行为（Codex 风险文档外链）不在 Oria 域 → 仅链接样式呈现（同 C1-3）。
const CONFIRM_COPY = {
  zh: {
    // fullAccessConfirm.warningTitle
    title: '要开启完整访问权限吗？',
    fullAutoTitle: '要开启全自动模式吗？',
    fullAutoWarning: '全自动模式不会请求审批或拦截高风险操作。',
    // fullAccessConfirm.warningDescription.codeMode（去品牌，删主语）
    description:
      '可以在未经你许可的情况下运行命令、使用互联网，并在这台电脑上的任意位置创建和编辑文件。这包括但不限于：',
    // fullAccessConfirm.files.*
    filesTitle: '文件和文件夹',
    filesDescription: '读取、创建、修改、上传或删除此计算机上任意位置的文件',
    // fullAccessConfirm.terminal.*
    terminalTitle: '终端命令',
    terminalDescription: '运行命令、安装软件和更改系统设置',
    // fullAccessConfirm.internet.*
    internetTitle: '互联网和已连接的应用',
    internetDescription: '访问网站、发送数据并使用已启用的插件',
    // fullAccessConfirm.riskDescriptionByModel（ICU 非 cyber 分支静态化）
    riskBefore: '这会带来敏感数据丢失或泄露、提示注入等风险。你可以将其关闭。',
    // permissionsDropdown.learnMore（同 C1-3 选择器）
    learnMore: '了解更多',
    // fullAccessConfirm.goBack
    cancel: '取消',
    // fullAccessConfirm.turnOnButton
    confirm: '确认',
    confirmFailed: '无法更改权限，请重试。',
  },
  en: {
    title: 'Turn on Full Access?',
    fullAutoTitle: 'Turn on Full Auto?',
    fullAutoWarning: 'Full Auto skips approval prompts and high-risk interception.',
    description:
      'It will be able to run commands, use the internet, and create and edit files anywhere on this computer without your permission. This includes but is not limited to:',
    filesTitle: 'Files and folders',
    filesDescription: 'Read, create, modify, upload, or delete files anywhere on this computer',
    terminalTitle: 'Terminal commands',
    terminalDescription: 'Run commands, install software, and change system settings',
    internetTitle: 'Internet and connected apps',
    internetDescription: 'Access websites, send data, and use enabled plugins',
    riskBefore:
      'This comes with risks like loss or exposure of sensitive data and prompt injection. You can turn this off.',
    learnMore: 'Learn more',
    cancel: 'Cancel',
    confirm: 'Confirm',
    confirmFailed: 'Could not change permissions. Please try again.',
  },
} as const;

interface FullAccessConfirmDialogProps {
  isOpen: boolean;
  policy?: 'trusted' | 'full-auto';
  onClose: () => void;
  /** Applies the full-access mode. Returns false when the switch fails (dialog stays open). */
  onConfirm: () => Promise<boolean> | boolean;
  language: AppSettings['language'];
}

export function languageKey(language: AppSettings['language']): 'en' | 'zh' {
  return language === 'zh' ? 'zh' : 'en';
}

export function FullAccessConfirmDialog({
  isOpen,
  policy = 'trusted',
  onClose,
  onConfirm,
  language,
}: FullAccessConfirmDialogProps) {
  const copy = CONFIRM_COPY[languageKey(language)];
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleClose = () => {
    if (submitting) return;
    setError('');
    onClose();
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      // Codex 语义：确认 → onConfirm() → onClose()（确认成功才关闭，失败保持打开可重试）。
      // 激活方式用按钮 onClick 而非 form submit：submit 事件的原生传播在 composer 画布
      // 内被截断、到不了 React 的根委托监听器（e2e 实证，详见批 B 报告），onSubmit 永不会触发。
      if (await onConfirm()) onClose();
      else setError(copy.confirmFailed);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : copy.confirmFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const capabilityRows = [
    { icon: FolderOpen, title: copy.filesTitle, description: copy.filesDescription },
    { icon: Terminal, title: copy.terminalTitle, description: copy.terminalDescription },
    { icon: Globe, title: copy.internetTitle, description: copy.internetDescription },
  ];

  return (
    <Modal isOpen={isOpen} onClose={handleClose} size="dialog" showClose={false}>
      <form data-oria-core-full-access-confirm className="text-sm leading-relaxed">
        <div className="flex flex-col pt-3 first:pt-0">
          <h2 className="flex items-center gap-2">
            <ShieldCheck className="shrink-0 text-text-400" size={16} />
            <span className="text-sm font-semibold text-text-100">
              {policy === 'full-auto' ? copy.fullAutoTitle : copy.title}
            </span>
          </h2>
        </div>
        <div className="flex flex-col pt-3 first:pt-0 text-text-400">
          <p className="text-pretty">{copy.description}</p>
          {policy === 'full-auto' && <p className="mt-2 text-warning">{copy.fullAutoWarning}</p>}
        </div>
        <div className="flex flex-col pt-3 first:pt-0">
          <div className="rounded-2xl bg-control/60 px-4 py-3">
            {capabilityRows.map(({ icon: Icon, title, description }) => (
              <div
                key={title}
                className="flex items-center gap-3 border-b border-border/70 py-2 first:pt-0 last:border-b-0 last:pb-0"
              >
                <Icon className="size-6 shrink-0 text-text-400" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-text-100">{title}</div>
                  <div className="text-xs text-text-400">{description}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="flex flex-col pt-3 first:pt-0 text-text-400">
          <p className="text-pretty">
            {copy.riskBefore}
            <span className="cursor-default underline decoration-dotted underline-offset-2">
              {copy.learnMore}
            </span>
          </p>
        </div>
        <div className="flex flex-col pt-3 first:pt-0">
          {error && (
            <p role="alert" className="mb-2 break-words text-xs text-danger">
              {formatOriaCoreComposerError(error, languageKey(language))}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={handleClose}
              data-oria-core-full-access-confirm-cancel
              className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 disabled:cursor-default disabled:opacity-60"
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit()}
              data-oria-core-full-access-confirm-submit
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-danger px-3 text-sm text-accent-fg transition-colors hover:bg-danger/90 disabled:cursor-default disabled:opacity-60"
            >
              <ShieldCheck size={14} />
              {copy.confirm}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
