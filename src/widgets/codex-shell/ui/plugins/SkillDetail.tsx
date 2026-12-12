/**
 * Skill detail dialogs: installed-skill detail and SkillHub marketplace detail.
 */

import { useEffect, useRef } from 'react';
import { ExternalLink, ShieldCheck, X } from 'lucide-react';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import type { SkillEntry } from './skill-page-utils';
import {
  formatCount,
  formatScope,
  formatSource,
  getSkillIcon,
  SkillIconBox,
  skillsPageCopy,
  type InstalledSkillRecord,
  type SkillMarketplaceItem,
} from './skill-card-utils';
import { shellCopy } from '../shell.utils';

function useDismissableOverlay(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEscapeDismissLayer({ enabled: true, onDismiss: onClose, priority: 300 });

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [onClose]);

  return ref;
}

/* ─── SkillDetailDialog component ─── */

export function SkillDetailDialog({
  skill,
  installedRecord,
  parentPluginInfo,
  onClose,
  language = 'zh',
}: {
  skill: SkillEntry;
  installedRecord?: InstalledSkillRecord;
  parentPluginInfo?: { name: string; enabled: boolean };
  onClose: () => void;
  language?: string;
}) {
  const ref = useDismissableOverlay(onClose);
  const icon = getSkillIcon(skill);
  const copy = skillsPageCopy(language);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm animate-codex-dialog-overlay-enter">
      <div
        ref={ref}
        className="w-full max-w-lg rounded-xl border border-border-subtle bg-bg-100 p-6 shadow-lg animate-codex-dialog-enter"
      >
        <div className="flex items-start justify-between">
          <div className="flex items-start gap-4">
            <SkillIconBox icon={icon} large />
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-semibold text-text-100">{skill.name}</h2>
              {parentPluginInfo && (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-text-500">
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    {parentPluginInfo.name}
                  </span>
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    {parentPluginInfo.enabled ? copy.enabled : copy.disabled}
                  </span>
                </div>
              )}
              {installedRecord && !parentPluginInfo && (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-text-500">
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    {formatSource(installedRecord.source, copy)}
                  </span>
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    {formatScope(installedRecord.scope, copy)}
                  </span>
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    v{installedRecord.version}
                  </span>
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md p-1.5 text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            <X size={18} />
          </button>
        </div>

        {skill.description && (
          <div className="mt-5">
            <h3 className="mb-2 text-sm font-semibold text-text-300">简介</h3>
            <p className="text-sm leading-6 text-text-400">{skill.description}</p>
          </div>
        )}

        {skill.filePath && !skill.filePath.startsWith('via ') && (
          <div className="mt-5">
            <h3 className="mb-2 text-sm font-semibold text-text-300">
              {shellCopy[language === 'zh' ? 'zh' : 'en'].pathLabel}
            </h3>
            <div className="rounded-md border border-border-subtle bg-bg-200 px-3 py-2">
              <code className="text-xs text-text-500 break-all">{skill.filePath}</code>
            </div>
          </div>
        )}

        {skill.tags.length > 0 && (
          <div className="mt-5">
            <h3 className="mb-2 text-sm font-semibold text-text-300">标签</h3>
            <div className="flex flex-wrap gap-2">
              {skill.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-border-subtle bg-bg-200 px-2.5 py-1 text-xs text-text-400"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="mt-5 flex items-center gap-2 text-xs text-text-500">
          <ShieldCheck size={14} />
          <span>{skill.enabled ? copy.enabled : copy.disabled}</span>
        </div>
      </div>
    </div>
  );
}

/* ─── SkillhubDetailDialog component ─── */

export function SkillhubDetailDialog({
  skill,
  onClose,
}: {
  skill: SkillMarketplaceItem;
  onClose: () => void;
}) {
  const ref = useDismissableOverlay(onClose);
  const icon = getSkillIcon(skill);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm animate-codex-dialog-overlay-enter">
      <div
        ref={ref}
        className="w-full max-w-lg rounded-xl border border-border-subtle bg-bg-100 p-6 shadow-lg animate-codex-dialog-enter"
      >
        <div className="flex items-start justify-between">
          <div className="flex items-start gap-4">
            <SkillIconBox icon={icon} large />
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-semibold text-text-100">{skill.name}</h2>
              <div className="mt-1.5 flex items-center gap-2 text-xs text-text-500">
                <span className="rounded border border-border-subtle px-2 py-0.5">
                  {skill.source === 'clawhub' ? 'ClawHub' : 'SkillHub'}
                </span>
                <span className="rounded border border-border-subtle px-2 py-0.5">
                  v{skill.version}
                </span>
                {skill.author && (
                  <span className="rounded border border-border-subtle px-2 py-0.5">
                    {skill.author}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md p-1.5 text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-5">
          <h3 className="mb-2 text-sm font-semibold text-text-300">简介</h3>
          <p className="text-sm leading-6 text-text-400">{skill.description}</p>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-4 text-xs text-text-500">
          <div className="rounded-md border border-border-subtle bg-bg-200 px-3 py-2 text-center">
            <div className="text-[15px] font-semibold text-text-300">
              {formatCount(skill.downloads)}
            </div>
            <div className="mt-0.5">下载</div>
          </div>
          <div className="rounded-md border border-border-subtle bg-bg-200 px-3 py-2 text-center">
            <div className="text-[15px] font-semibold text-text-300">{skill.stars}</div>
            <div className="mt-0.5">星标</div>
          </div>
          <div className="rounded-md border border-border-subtle bg-bg-200 px-3 py-2 text-center">
            <div className="text-[15px] font-semibold text-text-300">{skill.installs}</div>
            <div className="mt-0.5">安装</div>
          </div>
        </div>

        {skill.category && (
          <div className="mt-5 flex items-center gap-2 text-xs text-text-500">
            <ShieldCheck size={14} />
            <span>分类：{skill.category}</span>
          </div>
        )}

        {skill.homepage && (
          <div className="mt-4">
            <a
              href={skill.homepage}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-accent hover:text-accent-hover"
            >
              <ExternalLink size={14} />
              查看主页
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
