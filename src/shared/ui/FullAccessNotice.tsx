import { useState } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { AnimatePresence, motion } from 'motion/react';
import { ShieldAlert, X } from 'lucide-react';

import type { AppSettings } from '../../types';

// 镜像自 Codex v26.818.41509 · 文案逐字转录（zh: zh-CN-BQr_ouOR.js / en: app-initial-DwVrCWuo.js defaultMessage）
// composer.fullAccessWarning 完全访问风险提示弹窗（C1-3 重设计）：
// 紧凑提示位于右下角。
// 去品牌：ChatGPT → 语义本地化。
// “不再提示”全局关闭 30 天；“关闭”在本次应用会话内生效。
const WARNING_COPY = {
  zh: {
    // fullAccessWarning.title
    title: '完整访问权限已开启',
    // fullAccessWarning.descriptionWithLearnMore（去品牌）
    description: '可未经批准编辑文件并联网运行命令，请注意数据安全。',
    // 关闭按钮
    dismiss: '关闭',
    // "不再提示"：全局抑制 30 天
    dismissForever: '不再提示',
  },
  en: {
    title: 'Full access is on',
    description: 'Files and online commands can be changed or run without approval.',
    dismiss: 'Dismiss',
    dismissForever: "Don't remind again",
  },
} as const;

const SESSION_DISMISSED_KEY = 'oria:full-access-warning-dismissed-session:v1';
let dismissedInMemory = false;

function isDismissedForSession(): boolean {
  try {
    return dismissedInMemory || window.sessionStorage.getItem(SESSION_DISMISSED_KEY) === '1';
  } catch {
    return dismissedInMemory;
  }
}

function markDismissedForSession(): void {
  dismissedInMemory = true;
  try {
    window.sessionStorage.setItem(SESSION_DISMISSED_KEY, '1');
  } catch {
    // The module-level flag preserves dismissal when storage is unavailable.
  }
}

const DISMISSED_UNTIL_KEY = 'oria:full-access-warning-dismissed-until:v1';
const LEGACY_DISMISSED_UNTIL_KEY = 'new-cc:full-access-warning-dismissed-until:v1';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function isDismissedForThirtyDays(): boolean {
  try {
    const dismissedUntil = Number(
      window.localStorage.getItem(DISMISSED_UNTIL_KEY) ??
        window.localStorage.getItem(LEGACY_DISMISSED_UNTIL_KEY)
    );
    return Number.isFinite(dismissedUntil) && dismissedUntil > Date.now();
  } catch {
    return false;
  }
}

function markDismissedForThirtyDays(): void {
  try {
    window.localStorage.setItem(DISMISSED_UNTIL_KEY, String(Date.now() + THIRTY_DAYS_MS));
  } catch {
    // localStorage unavailable
  }
}

export function FullAccessNotice({
  fullAccess,
  userJustToggledFullAccess = false,
  language,
  visible,
}: {
  fullAccess: boolean;
  visible: boolean;
  hasMessages?: boolean;
  userJustToggledFullAccess?: boolean;
  language: AppSettings['language'];
  /** Conversation identity; dismissal applies across all conversations. */
  sessionKey: string | null;
}) {
  const copy = WARNING_COPY[languageKey(language)];
  const [dismissedForSession, setDismissedForSession] = useState(isDismissedForSession);
  const dismiss = () => {
    markDismissedForSession();
    setDismissedForSession(true);
  };

  // Only show the toast when the user explicitly toggles full access on in this
  // session; opening existing conversations or restarting with inherited full
  // access stays quiet instead of popping a recurring bottom-right alert.
  const show =
    visible &&
    fullAccess &&
    userJustToggledFullAccess &&
    !dismissedForSession &&
    !isDismissedForSession() &&
    !isDismissedForThirtyDays();

  return createPortal(
    <AnimatePresence>
      {show && (
        <motion.div
          key="full-access-warning"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.16 }}
          className="fixed bottom-4 right-4 z-toast w-full max-w-[360px] max-sm:max-w-[calc(100%_-_2rem)]"
        >
          <div
            role="alert"
            data-oria-core-full-access-warning
            className="flex items-start gap-2 rounded-xl border border-warning/30 bg-[color:color-mix(in_srgb,var(--oria-surface-elevated)_95%,transparent)] px-3 py-2 shadow-popover backdrop-blur-md"
          >
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-text-100">{copy.title}</div>
              <p className="m-0 mt-0.5 text-xs text-text-400">{copy.description}</p>
              <div className="mt-1 flex justify-end gap-1 text-xs">
                <button
                  type="button"
                  data-oria-core-full-access-warning-dismiss-30-days
                  className="rounded-md px-2 py-1 text-text-400 hover:bg-control-hover hover:text-text-100"
                  onClick={() => {
                    markDismissedForThirtyDays();
                    setDismissedForSession(true);
                  }}
                >
                  {copy.dismissForever}
                </button>
                <button
                  type="button"
                  data-oria-core-full-access-warning-dismiss-session-btn
                  className="rounded-md px-2 py-1 text-text-400 hover:bg-control-hover hover:text-text-100"
                  onClick={dismiss}
                >
                  {copy.dismiss}
                </button>
              </div>
            </div>
            <button
              type="button"
              data-oria-core-full-access-warning-dismiss-session
              aria-label={copy.dismiss}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
              onClick={dismiss}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

function languageKey(language: AppSettings['language']): 'en' | 'zh' {
  return language === 'zh' ? 'zh' : 'en';
}
