import { useState } from 'react';
import { OriaNoticeStrip } from './OriaNoticeStrip';

const FEATURE_HINTS_STORAGE_KEY = 'oria.feature-hints.v1';

export type FeatureHintId = 'starmap' | 'companion' | 'routing' | 'remote-ssh';

const FEATURE_HINT_COPY: Record<FeatureHintId, { zh: string; en: string }> = {
  starmap: {
    zh: '记忆星图已默认开启：滚轮/双指可自由缩放，点击节点查看来源与关联，点击右上角可切换全局或 2 跳局部视图。',
    en: 'Memory Starmap is active by default: scroll or pinch to zoom freely, click any node to inspect links, or toggle Global / 2-hop Local view.',
  },
  companion: {
    zh: '点击桌面伙伴打开小窗，拖入文件预览，或查看后台任务进度。',
    en: 'Click your desktop companion to open the panel, preview files or check background tasks.',
  },
  routing: {
    zh: '任务默认由 Oria 核心使用主对话模型完成。可为各类任务选择本机引擎和模型。',
    en: 'Tasks use Oria Core and your primary chat model by default. Choose an engine and model for each task type.',
  },
  'remote-ssh': {
    zh: '远程副机采用按需授权模式：所有 Bot 默认共用主选设备，可在此添加或切换已配置 SSH 主机，绝不会在未授权时扫描本机配置。',
    en: 'Remote hosts are opt-in: Bots share your default host by default, and you can bind or switch configured SSH hosts here without unsolicited scans.',
  },
};

function readDismissedFeatureHints(): Set<string> {
  try {
    if (typeof window === 'undefined') return new Set();
    const raw = window.localStorage.getItem(FEATURE_HINTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item) => typeof item === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeDismissedFeatureHint(featureId: FeatureHintId): void {
  try {
    if (typeof window === 'undefined') return;
    const next = readDismissedFeatureHints();
    next.add(featureId);
    window.localStorage.setItem(FEATURE_HINTS_STORAGE_KEY, JSON.stringify([...next]));
  } catch {
    // Ignore storage failures in restricted environments.
  }
}

export function FeatureFirstUseHint({
  featureId,
  language,
}: {
  featureId: FeatureHintId;
  language?: string;
}) {
  const [dismissed, setDismissed] = useState(() => readDismissedFeatureHints().has(featureId));
  if (dismissed) return null;
  const zh = language === 'zh' || language === 'zh-CN';
  return (
    <OriaNoticeStrip
      tone="info"
      role="note"
      data-feature-first-use-hint={featureId}
      onDismiss={() => {
        writeDismissedFeatureHint(featureId);
        setDismissed(true);
      }}
      dismissLabel={zh ? '知道了' : 'Got it'}
    >
      <p className="m-0">
        {zh ? FEATURE_HINT_COPY[featureId].zh : FEATURE_HINT_COPY[featureId].en}
      </p>
    </OriaNoticeStrip>
  );
}
