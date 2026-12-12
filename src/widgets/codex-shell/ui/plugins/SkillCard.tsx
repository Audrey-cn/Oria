/**
 * Skill card components: installed-skill row card and SkillHub marketplace card.
 * Shared primitives (icons, copy, formatters) live in skill-card-utils.tsx.
 */

import { useState } from 'react';
import { Ban, Download, KeyRound, RefreshCw, ShieldCheck, Trash2, Zap } from 'lucide-react';
import type { SkillEntry } from './skill-page-utils';
import { PAGE_BUTTON_CLASSES } from './shared';
import {
  formatCount,
  formatScope,
  formatSource,
  getSkillIcon,
  SkillIconBox,
  skillsPageCopy,
  TAG_BASE,
  type InstalledSkillRecord,
  type SkillMarketplaceItem,
} from './skill-card-utils';
import { SkillDetailDialog, SkillhubDetailDialog } from './SkillDetail';

const ACTION_BUTTON_BASE =
  'inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';

const ACTION_BUTTON_ENABLE = `${ACTION_BUTTON_BASE} border-success/25 bg-success/10 text-success hover:bg-success/20`;

const ACTION_BUTTON_DISABLE = `${ACTION_BUTTON_BASE} border-border-default bg-control text-text-400 hover:bg-control-hover hover:text-text-300`;

const ACTION_BUTTON_REMOVE = `${ACTION_BUTTON_BASE} border-danger/25 bg-danger/10 text-danger hover:bg-danger/20`;

/* ─── SkillCard component ─── */

export function SkillCard({
  skill,
  installedRecord,
  onUninstall,
  parentPluginInfo,
  onToggleEnabled,
  onUpdate,
  updating = false,
  language = 'zh',
}: {
  skill: SkillEntry;
  installedRecord?: InstalledSkillRecord;
  onUninstall?: () => void;
  parentPluginInfo?: { name: string; enabled: boolean };
  onToggleEnabled?: () => void;
  onUpdate?: () => void;
  updating?: boolean;
  language?: string;
}) {
  const icon = getSkillIcon(skill);
  const [showDetail, setShowDetail] = useState(false);
  const copy = skillsPageCopy(language);
  const enableBlocked =
    !skill.enabled && installedRecord?.securityVerdict === 'block' && Boolean(installedRecord);
  const showControls = Boolean(
    parentPluginInfo || installedRecord || onToggleEnabled || onUpdate || onUninstall
  );

  return (
    <>
      <div
        className="group flex min-w-0 cursor-pointer flex-col items-stretch rounded-lg border border-border-subtle bg-bg-100 px-4 py-3 transition-colors hover:border-border-strong hover:bg-bg-200"
        onClick={() => setShowDetail(true)}
      >
        <div className="flex min-w-0 items-center gap-3" data-skill-card-primary="true">
          <SkillIconBox icon={icon} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold text-text-100">{skill.name}</div>
            <div className="truncate text-xs text-text-500">{skill.description || ''}</div>
          </div>
        </div>
        {showControls && (
          <div
            className="mt-3 flex min-w-0 flex-wrap items-center gap-2"
            data-skill-card-controls="true"
            onClick={(e) => e.stopPropagation()}
          >
            {parentPluginInfo && (
              <span className={`${TAG_BASE} max-w-full whitespace-normal break-words`}>
                {copy.controlledByPlugin(parentPluginInfo.name)}
              </span>
            )}
            {installedRecord && !parentPluginInfo && (
              <>
                <span className={TAG_BASE}>{formatSource(installedRecord.source, copy)}</span>
                <span className={TAG_BASE}>{formatScope(installedRecord.scope, copy)}</span>
                {installedRecord.securityStatus && (
                  <span className={`${TAG_BASE} max-w-full whitespace-normal break-words`}>
                    {installedRecord.securityStatus}
                  </span>
                )}
              </>
            )}
            {onToggleEnabled && (
              <button
                type="button"
                onClick={onToggleEnabled}
                data-skill-toggle={installedRecord?.slug ?? skill.id}
                disabled={enableBlocked}
                title={enableBlocked ? installedRecord?.securityStatus : undefined}
                className={skill.enabled ? ACTION_BUTTON_DISABLE : ACTION_BUTTON_ENABLE}
                aria-label={
                  skill.enabled ? `${copy.disable} ${skill.name}` : `${copy.enable} ${skill.name}`
                }
              >
                {skill.enabled ? <Ban size={16} /> : <Zap size={16} />}
                <span>{skill.enabled ? copy.disable : copy.enable}</span>
              </button>
            )}
            {installedRecord && onUpdate && !parentPluginInfo && (
              <button
                type="button"
                onClick={onUpdate}
                data-skill-update={installedRecord.slug}
                disabled={updating}
                className={ACTION_BUTTON_DISABLE}
                aria-label={`${copy.update} ${skill.name}`}
              >
                <RefreshCw size={16} className={updating ? 'animate-spin' : undefined} />
                <span>{updating ? copy.updating : copy.update}</span>
              </button>
            )}
            {installedRecord && onUninstall && !parentPluginInfo && (
              <button
                type="button"
                onClick={onUninstall}
                data-skill-remove={installedRecord.slug}
                className={ACTION_BUTTON_REMOVE}
                aria-label={`${copy.remove} ${skill.name}`}
              >
                <Trash2 size={16} />
                <span>{copy.remove}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {showDetail && (
        <SkillDetailDialog
          skill={skill}
          installedRecord={installedRecord}
          parentPluginInfo={parentPluginInfo}
          onClose={() => setShowDetail(false)}
          language={language}
        />
      )}
    </>
  );
}

/* ─── SkillhubCard component ─── */

export function SkillhubCard({
  skill,
  installing,
  onInstall,
  onUpdate,
  copy,
}: {
  skill: SkillMarketplaceItem;
  installing: boolean;
  onInstall: () => void;
  onUpdate: () => void;
  copy: ReturnType<typeof skillsPageCopy>;
}) {
  const icon = getSkillIcon(skill);
  const [showDetail, setShowDetail] = useState(false);

  return (
    <>
      <article
        className="flex min-h-[132px] cursor-pointer flex-col rounded-lg border border-border-subtle bg-bg-100 p-4 shadow-control transition-colors hover:border-border-strong"
        onClick={() => setShowDetail(true)}
      >
        <div className="flex items-start gap-3">
          <SkillIconBox icon={icon} large />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-[15px] font-semibold text-text-100">{skill.name}</h3>
              {skill.requiresApiKey && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/25 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                  <KeyRound size={12} />
                  {copy.apiKey}
                </span>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-sm leading-5 text-text-400">{skill.description}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-500">
          <span>{skill.source === 'clawhub' ? 'ClawHub' : 'SkillHub'}</span>
          <span>
            {skill.updateAvailable && skill.installedVersion
              ? `v${skill.installedVersion} → v${skill.version}`
              : `v${skill.version}`}
          </span>
          <span>{copy.downloads(formatCount(skill.downloads))}</span>
          <span>{copy.stars(skill.stars)}</span>
        </div>
        <div
          className="mt-auto flex items-center justify-between gap-3 pt-3"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="inline-flex items-center gap-1 text-xs text-text-500">
            <ShieldCheck size={12} />
            {skill.category || copy.skill}
          </span>
          {skill.updateAvailable ? (
            <button
              type="button"
              onClick={onUpdate}
              disabled={installing}
              data-skill-update={skill.slug}
              className={PAGE_BUTTON_CLASSES}
            >
              <RefreshCw size={16} className={installing ? 'animate-spin' : undefined} />
              <span>{installing ? copy.updating : copy.update}</span>
            </button>
          ) : skill.installed ? (
            <span className="rounded border border-border-subtle px-2 py-1 text-xs text-text-500">
              {copy.installed}
            </span>
          ) : (
            <button
              type="button"
              onClick={onInstall}
              disabled={installing}
              className={PAGE_BUTTON_CLASSES}
            >
              <Download size={16} />
              <span>{installing ? copy.installing : copy.install}</span>
            </button>
          )}
        </div>
      </article>

      {showDetail && <SkillhubDetailDialog skill={skill} onClose={() => setShowDetail(false)} />}
    </>
  );
}
