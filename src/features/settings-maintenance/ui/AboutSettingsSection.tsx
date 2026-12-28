import { useEffect, useState } from 'react';
import { tLang } from '@/shared/i18n';
import { useAppUpdate } from '@/shared/stores/useAppUpdate';
import { ConfirmDialog } from '@/shared/ui/ConfirmDialog';
import { BRAND } from '@/shared/brand';
import {
  Download,
  ExternalLink,
  FileText,
  GitFork,
  MessageSquare,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import oriaEmblemUrl from '../../../resources/oria-emblem.webp';
import packageMetadata from '../../../../package.json';
import {
  Button,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';
import type { MaintenanceSettingsSectionProps } from './section-helpers';

interface PlatformInfo {
  os: 'windows' | 'macos' | 'linux';
  arch: 'x64' | 'arm64' | 'ia32';
  distro?: string;
  version?: string;
  isWSL: boolean;
  hasDocker: boolean;
  hasGit: boolean;
  hasNode: boolean;
  hasPython: boolean;
}

const releaseUrl = 'https://github.com/Audrey-cn/Oria/releases';

export function AboutSettingsSection({
  settings,
  t,
  onOpenModels,
}: MaintenanceSettingsSectionProps & { onOpenModels?: () => void }) {
  const { update, session } = useAppUpdate();
  const [confirmVersion, setConfirmVersion] = useState<string>();
  const [appVersion, setAppVersion] = useState(packageMetadata.version);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo | null>(null);

  useEffect(() => {
    void window.electronAPI
      ?.getAppVersion?.()
      .then((version) => {
        if (version) setAppVersion(version.replace(/^v/i, ''));
      })
      .catch(() => undefined);
    const api = window.electronAPI?.platformDetect;
    if (!api?.getInfo) return;
    void api
      .getInfo()
      .then((info) => {
        if (info && typeof info === 'object' && 'os' in info) {
          setPlatformInfo(info as PlatformInfo);
        }
      })
      .catch(() => undefined);
  }, []);

  const applicationTitle = settings.language === 'zh' ? '应用' : 'Application';
  const resourcesTitle = settings.language === 'zh' ? '资源' : 'Resources';
  const zh = settings.language === 'zh';
  const [logError, setLogError] = useState(false);
  const [failedLink, setFailedLink] = useState<string>();
  const openExternal = async (url: string) => {
    setFailedLink(undefined);
    try {
      if (window.electronAPI?.openExternalUrl) {
        const result = await window.electronAPI.openExternalUrl(url);
        if (result?.ok === false) setFailedLink(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      setFailedLink(url);
    }
  };
  const linkError = failedLink && (
    <SettingsStateRow
      state="error"
      title={
        zh ? '未能打开浏览器，请复制以下链接。' : 'Could not open your browser. Copy this link.'
      }
      description={<span className="select-text break-all">{failedLink}</span>}
    />
  );
  const resources = [
    {
      title: zh ? 'GitHub 仓库' : 'GitHub repository',
      icon: GitFork,
      url: 'https://github.com/Audrey-cn/Oria',
    },
    {
      title: zh ? '提交 Issue / 反馈建议' : 'Report an issue or share feedback',
      icon: MessageSquare,
      url: 'https://github.com/Audrey-cn/Oria/issues/new',
    },
  ];
  const checking = update.status === 'checking';
  const ready = update.status === 'ready';
  const showWindowsRollback = !platformInfo || platformInfo.os === 'windows';
  const backup = zh
    ? '升级前请完全退出 Oria 和网关，离线备份整个用户数据目录和工作区。'
    : 'Before upgrading, quit Oria and its gateway. Back up the entire user data folder and workspace offline.';
  const rollback = showWindowsRollback
    ? zh
      ? 'Windows 回退必须恢复升级前的离线备份。没有备份请保留新版。'
      : 'Windows rollback requires the pre-upgrade offline backup. Without it, stay on the newer version.'
    : zh
      ? '回退前请另存新版数据。回退不会撤销已写出的文件。'
      : 'Before rolling back, save a separate copy of the upgraded data. Files already written will remain.';
  const targetVersion = ready || update.status === 'available' ? update.version : undefined;
  const error =
    update.status === 'error'
      ? tLang(settings.language, 'settings.about.updateError')
      : update.status === 'download-error'
        ? zh
          ? '下载失败，请重新检查更新。'
          : 'Download failed. Check for updates again.'
        : update.status === 'install-error'
          ? zh
            ? '未能重启安装，请重新检查更新。'
            : 'Could not restart to install. Check for updates again.'
          : null;
  const manualDownload = (
    <Button variant="secondary" size="sm" onClick={() => void openExternal(releaseUrl)}>
      {zh ? '手动下载' : 'Download manually'}
      <ExternalLink size={12} aria-hidden="true" />
    </Button>
  );

  return (
    <div
      data-settings-view-registry="about"
      className="flex flex-col gap-[var(--settings-section-gap)]"
    >
      <SettingsSection title={t.application ?? applicationTitle}>
        <SettingsCard className="@container">
          <SettingsRowStack>
            <SettingsRow
              layout="responsive"
              icon={<img src={oriaEmblemUrl} alt="" className="h-9 w-9 object-contain" />}
              title={
                <span className="inline-flex items-baseline gap-2">
                  {BRAND.displayName[settings.language === 'zh' ? 'zh' : 'en']}
                  <span className="text-xs font-normal tabular-nums text-text-400">
                    v{appVersion}
                  </span>
                </span>
              }
              description={t.aboutText}
            >
              {update.status === 'downloading' ? (
                <div className="flex flex-col gap-1 text-xs tabular-nums text-text-200">
                  <span>
                    {zh ? '正在下载' : 'Downloading'} v{update.version} · {update.percent}%
                  </span>
                  <progress
                    aria-label={zh ? '更新下载进度' : 'Update download progress'}
                    value={update.percent}
                    max={100}
                    className="h-1.5 w-full accent-accent"
                  />
                </div>
              ) : update.status === 'installing' ? (
                <span role="status" className="text-xs text-text-200">
                  {zh ? '正在重启…' : 'Restarting…'}
                </span>
              ) : ready ? (
                <Button size="sm" onClick={() => setConfirmVersion(update.version)}>
                  {zh ? '重启并安装' : 'Restart and install'} v{update.version}
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {update.status === 'current' && (
                    <span className="text-xs text-text-300" role="status">
                      {tLang(settings.language, 'settings.about.updateUpToDate')}
                    </span>
                  )}
                  <Button variant="secondary" size="sm" onClick={session.check} disabled={checking}>
                    <RefreshCw size={12} className={checking ? 'animate-spin' : undefined} />
                    {checking
                      ? tLang(settings.language, 'settings.about.updateChecking')
                      : tLang(settings.language, 'settings.about.updateCheck')}
                  </Button>
                </div>
              )}
            </SettingsRow>
            {update.status === 'available' && (
              <SettingsRow
                layout="responsive"
                title={
                  <span role="status">
                    {tLang(settings.language, 'settings.about.updateAvailable', {
                      version: update.version,
                    })}
                  </span>
                }
                description={
                  update.canInstall
                    ? zh
                      ? '下载后由你确认重启安装。'
                      : 'You choose when to restart and install.'
                    : zh
                      ? '此版本需从发布页下载安装。'
                      : 'Download and install this update from the releases page.'
                }
              >
                {update.canInstall ? (
                  <Button size="sm" onClick={session.download}>
                    <Download size={12} aria-hidden="true" />
                    {zh ? '下载更新' : 'Download update'}
                  </Button>
                ) : (
                  manualDownload
                )}
              </SettingsRow>
            )}
            {targetVersion && (
              <details className="px-3 py-2 text-xs leading-5 text-text-300">
                <summary className="cursor-pointer text-text-100">
                  {zh ? '备份与回退指南' : 'Backup and rollback guide'} · v{appVersion} → v
                  {targetVersion}
                </summary>
                <p>
                  {zh ? '先完成或取消任务。' : 'Finish or cancel active tasks first. '}
                  {backup}
                </p>
                <p>{rollback}</p>
                {showWindowsRollback && (
                  <p>
                    {zh
                      ? '在 Windows 上，请先单独保存新版数据，再把完整备份恢复到原路径，最后启动旧版。切勿用旧版直接打开新版数据。'
                      : 'On Windows, save the upgraded data separately, restore the complete backup to its original location, then start the older app. Never open upgraded data directly in the older app.'}
                  </p>
                )}
              </details>
            )}
            {update.status === 'unavailable' && (
              <SettingsRow
                layout="responsive"
                title={
                  <span role="status">
                    {zh ? '暂时无法检查更新' : 'Update checks are unavailable'}
                  </span>
                }
              >
                {manualDownload}
              </SettingsRow>
            )}
            {error && <SettingsStateRow state="error" title={error} action={manualDownload} />}
            {failedLink === releaseUrl && linkError}
            {confirmVersion && ready && confirmVersion === update.version && (
              <ConfirmDialog
                title={zh ? `安装 Oria v${confirmVersion}？` : `Install Oria v${confirmVersion}?`}
                message={
                  zh
                    ? `Oria 将重启，任务可能中断。请先保存工作。${backup}${rollback}如需备份，请选「稍后」。`
                    : `Oria will restart. Save your work first. Running tasks may be interrupted. ${backup} ${rollback} Choose Later if you still need to back up.`
                }
                confirmLabel={zh ? '立即重启并安装' : 'Restart and install now'}
                cancelLabel={zh ? '稍后' : 'Later'}
                danger={false}
                onCancel={() => setConfirmVersion(undefined)}
                onConfirm={() => {
                  setConfirmVersion(undefined);
                  return session.install(confirmVersion);
                }}
              />
            )}
            <SettingsRow title={t.aboutStack} layout="responsive">
              <div className="grid grid-cols-2 gap-2 text-xs text-text-400 @min-[461px]:grid-cols-4">
                <span>Electron {packageMetadata.devDependencies.electron}</span>
                <span>React {packageMetadata.devDependencies.react}</span>
                <span>Zustand {packageMetadata.devDependencies.zustand}</span>
                <span>{BRAND.engineDisplayName.en}</span>
              </div>
            </SettingsRow>
            {platformInfo ? (
              <SettingsRow
                title={t.systemInfo || 'System Info'}
                layout="responsive"
                description={`${platformInfo.os}${platformInfo.isWSL ? ' (WSL)' : ''} · ${platformInfo.arch}${platformInfo.version ? ` · ${platformInfo.version}` : ''}`}
              >
                <span className="text-xs text-text-400">
                  Git {platformInfo.hasGit ? '✓' : '✗'} · Node {platformInfo.hasNode ? '✓' : '✗'} ·
                  Python {platformInfo.hasPython ? '✓' : '✗'} · Docker{' '}
                  {platformInfo.hasDocker ? '✓' : '✗'}
                </span>
              </SettingsRow>
            ) : null}
          </SettingsRowStack>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t.resources ?? resourcesTitle}>
        <SettingsCard>
          <SettingsRowStack>
            {resources.map(({ title, icon: Icon, url }) => (
              <SettingsRow
                key={url}
                icon={<Icon className="icon-sm" aria-hidden="true" />}
                title={title}
              >
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={title}
                  onClick={() => void openExternal(url)}
                >
                  {zh ? '打开' : 'Open'} <ExternalLink size={12} aria-hidden="true" />
                </Button>
              </SettingsRow>
            ))}
            <SettingsRow
              icon={<FileText className="icon-sm" aria-hidden="true" />}
              title={zh ? '应用日志与诊断' : 'App logs and diagnostics'}
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={typeof window === 'undefined' || !window.electronAPI?.logger?.openLogFile}
                onClick={async () => {
                  setLogError(false);
                  try {
                    await window.electronAPI?.logger?.openLogFile();
                  } catch {
                    setLogError(true);
                  }
                }}
              >
                {zh ? '打开日志' : 'Open logs'}
              </Button>
            </SettingsRow>
            {failedLink !== releaseUrl && linkError}
            {logError ? (
              <SettingsStateRow
                state="error"
                title={zh ? '无法打开应用日志' : 'Could not open app logs'}
              />
            ) : null}
            <SettingsRow
              icon={<Sparkles className="icon-sm" aria-hidden="true" />}
              title={zh ? '开屏引导预览' : 'Onboarding preview'}
              description={
                zh
                  ? '预览开屏引导与数据迁移向导。'
                  : 'Preview onboarding and the data migration wizard.'
              }
              rowId="about.onboarding-preview"
            >
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent('oria:open-onboarding-preview', { detail: { onOpenModels } })
                  )
                }
              >
                {zh ? '预览' : 'Preview'}
              </Button>
            </SettingsRow>
          </SettingsRowStack>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
