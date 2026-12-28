import type {
  RpeBuild,
  RpeComponentAction,
  RpeComponentState,
  RpeChannel,
} from '@electron/shared/rpe-workflow';
import { Button, Toggle } from '../../../shared/ui';

const channelLabel = (channel: RpeChannel, zh: boolean) =>
  channel === 'verified'
    ? zh
      ? '已验证（推荐）'
      : 'Verified (recommended)'
    : channel === 'upstream'
      ? zh
        ? '上游稳定'
        : 'Upstream stable'
      : zh
        ? '预览实验'
        : 'Experimental preview';

const shortSha = (revision: string) =>
  revision.length > 12 ? `${revision.slice(0, 7)}…${revision.slice(-4)}` : revision;

const problemText = (problem: RpeComponentState['problem'], zh: boolean) => {
  if (!problem) return '';
  const en = {
    offline: 'We are offline so the check could not reach the server',
    untrusted: 'This build failed trust verification so it will not be used',
    incompatible: 'This build does not match this application',
    busy: 'Tasks are still pending so wait for them then try again',
    failed: 'The step did not finish so you can try again',
    'review-required':
      'Workflow paused. Check the original installation for a pinned version or unfinished tasks. If the indexes disagree, keep both copies and seek help before resuming. Never overwrite either ledger.',
    recovered: 'An available build was restored after a problem',
    development: 'Development builds are read only in this app',
    pinned: 'Installs are blocked while the version is pinned',
  };
  const zhText = {
    offline: '连接更新服务失败，请稍后重试。',
    untrusted: '签名或文件校验未通过，已保留当前版本。',
    incompatible: '此版本与当前应用不匹配',
    busy: '请先处理待审批提案，等正在运行的任务完成后重试。',
    failed: '操作未完成，已保留当前版本。',
    'review-required':
      '工作流已暂停。请在原版检查固定版本和未完成任务。若两版索引不一致，请保留两份原件并联系支持人员核对，切勿覆盖账本或沿用旧审批。',
    recovered: '组件加载失败，已恢复到可用版本。',
    development: '开发环境使用本地引擎，版本管理仅在安装版可用。',
    pinned: '版本已固定，请先解除固定。',
  };
  return zh ? zhText[problem] : en[problem];
};

export function RpeVersionPanel({
  zh,
  state,
  run,
}: {
  zh: boolean;
  state: RpeComponentState;
  run: (action: RpeComponentAction) => void;
}) {
  const {
    current,
    previous,
    available,
    channel,
    pinned,
    autoCheck,
    checkedAt,
    upstream,
    notice,
    phase,
    percent,
    problem,
  } = state;
  if (problem === 'development')
    return <p className="text-xs text-text-400">{problemText(problem, zh)}</p>;
  const busy = phase !== 'idle';
  const lock = busy || pinned;
  const t = (en: string, zhText: string) => (zh ? zhText : en);
  const copy = {
    title: t('Runtime build', '运行版本'),
    provenance: t('Source', '来源'),
    commit: t('Commit', '提交'),
    check: t('Check for updates', '检查更新'),
    checking: t('Checking', '检查中'),
    progress: t('Progress', '进度'),
    available: t('Compatible builds', '兼容版本'),
    newest: t('newest', '最新'),
    installed: t('installed', '已安装'),
    install: t('Install and restart RPE', '安装并重启 RPE'),
    dismiss: t('Dismiss', '稍后再说'),

    upstream: t('Upstream release', '上游发布'),
    upstreamSame: t('Same release number. Builds may differ.', '版本号相同，构建可能不同。'),

    pending: t('Finish pending tasks before switching', '有待审批或运行中的任务时无法切换。'),
    settings: t('Version management', '版本管理'),
    autoCheck: t('Check daily without downloading', '每天检查，仅提醒不下载'),
    pin: t('Pin this version', '固定此版本'),
    channel: t('Channel', '通道'),
    rollback: t('Use previous version', '恢复上一个版本'),
    restore: t('Restore bundled version', '恢复内置版本'),
    import: t('Import .oria-rpe', '导入 .oria-rpe 离线包'),
    technical: t('Technical details', '技术详情'),
    hash: t('SHA256', 'SHA256'),

    verification: t(
      'Only signed Oria packages with a matching SHA-256 are accepted.',
      '仅接受通过 Oria 签名和 SHA-256 校验的组件包。'
    ),
    native: t(
      'The change applies to all profiles and requires your confirmation.',
      '切换影响本机所有配置，须由你确认。'
    ),
  };
  const phaseText = (p: RpeComponentState['phase']) =>
    t(
      p === 'checking'
        ? 'Checking'
        : p === 'downloading'
          ? 'Downloading'
          : p === 'testing'
            ? 'Testing'
            : p === 'switching'
              ? 'Switching'
              : 'Ready',
      p === 'checking'
        ? '检查中'
        : p === 'downloading'
          ? '下载中'
          : p === 'testing'
            ? '测试中'
            : p === 'switching'
              ? '切换中'
              : '就绪'
    );
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-text-100 font-medium">
          {copy.title} {current.version}
        </span>
        <span className="text-text-400 text-xs">
          {copy.provenance}{' '}
          {t(current.track, current.track === 'bundled' ? '内置' : channelLabel(current.track, zh))}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => run({ type: 'check' })}
        >
          {busy && phase === 'checking' ? copy.checking : copy.check}
        </Button>
        {checkedAt !== null && (
          <span className="text-text-400 text-xs">
            {t('Last checked', '上次检查')}{' '}
            {new Date(checkedAt).toLocaleString(zh ? 'zh-CN' : 'en', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        )}
        {(!checkedAt || busy) && phase !== 'checking' && (
          <span className="text-text-400 text-xs" aria-live="polite">
            {phaseText(phase)}
          </span>
        )}
        {percent !== null && (
          <span className="text-accent text-xs">
            {copy.progress} {Math.round(percent)}%
          </span>
        )}
      </div>

      {phase === 'downloading' && (
        <progress
          className="w-full h-1.5 accent-accent"
          aria-label={copy.progress}
          value={percent ?? 0}
          max={100}
        />
      )}
      {problem && (
        <p role="status" className="text-text-100 text-xs">
          {problemText(problem, zh)}
        </p>
      )}

      {upstream &&
        (upstream === current.version || !available.some((b) => b.version === upstream)) && (
          <p className="text-text-400 text-xs">
            {copy.upstream} {upstream}
            {upstream === current.version
              ? ` ${copy.upstreamSame}`
              : t(' · No compatible update in this channel', ' · 本渠道暂无对应升级')}
          </p>
        )}

      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-text-100 font-medium">{t('Update available', '发现可用更新')}</span>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => run({ type: 'dismiss' })}
          >
            {copy.dismiss}
          </Button>
        </div>
      )}

      {available.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-text-400 text-xs">{copy.available}</p>
          <div className="flex flex-col gap-1">
            {available.map((build: RpeBuild, index: number) => (
              <div
                key={build.sha256}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3"
              >
                <span className="text-text-100 font-medium">{build.version}</span>
                {index === 0 && <span className="text-accent text-xs">{copy.newest}</span>}
                {build.sha256 === current.sha256 && (
                  <span className="text-text-400 text-xs">{copy.installed}</span>
                )}
                <span className="text-text-400 text-xs">
                  {shortSha(build.revision)} ·{' '}
                  {build.track === 'bundled' ? copy.installed : channelLabel(build.track, zh)}
                </span>
                <Button
                  size="sm"
                  disabled={lock || build.sha256 === current.sha256}
                  onClick={() => run({ type: 'install', sha256: build.sha256 })}
                >
                  {copy.install}
                </Button>
                {build.notes && (
                  <p className="text-text-400 text-xs w-full break-words whitespace-pre-line">
                    {build.notes}
                  </p>
                )}
              </div>
            ))}
          </div>
          <p className="text-text-400 text-xs">{copy.pending}</p>
        </div>
      )}

      <details className="text-text-400 text-xs">
        <summary className="cursor-pointer text-text-100">{copy.settings}</summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <span>{copy.autoCheck}</span>
            <Toggle
              aria-label={copy.autoCheck}
              disabled={busy}
              checked={autoCheck}
              onChange={(value) => run({ type: 'autoCheck', value })}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>{copy.pin}</span>
            <Toggle
              aria-label={copy.pin}
              disabled={busy}
              checked={pinned}
              onChange={(value) => run({ type: 'pin', value })}
            />
          </div>
          <label className="flex flex-wrap justify-between items-center gap-2">
            <span>{copy.channel}</span>
            <select
              className="bg-transparent text-text-100"
              disabled={busy}
              value={channel}
              onChange={(e) => run({ type: 'channel', channel: e.target.value as RpeChannel })}
            >
              <option value="verified">{channelLabel('verified', zh)}</option>
              <option value="upstream">{channelLabel('upstream', zh)}</option>
              <option value="preview">{channelLabel('preview', zh)}</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={lock || !previous}
              onClick={() => run({ type: 'rollback' })}
            >
              {copy.rollback}
              {previous ? ' · ' + previous.version : ''}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={lock || current.track === 'bundled'}
              onClick={() => run({ type: 'restore' })}
            >
              {copy.restore}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={lock}
              onClick={() => run({ type: 'import' })}
            >
              {copy.import}
            </Button>
          </div>
          {pinned && (
            <p className="text-text-400 text-xs">
              {t(
                'Unpin to install, import, roll back or restore',
                '解除固定后才能安装、导入、回退或恢复。'
              )}
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-text-100">{copy.technical}</summary>
            <div className="mt-2 flex flex-col gap-1">
              <span className="break-all select-text">
                {copy.commit} {current.revision}
              </span>
              <span className="break-all select-text">
                {copy.hash} {current.sha256}
              </span>
              <span>{copy.verification}</span>
              <span>{copy.native}</span>
            </div>
          </details>
        </div>
      </details>
    </div>
  );
}
