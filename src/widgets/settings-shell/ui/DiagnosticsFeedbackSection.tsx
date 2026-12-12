import { useState, type ReactNode } from 'react';
import { ChevronDown, ClipboardCopy, ExternalLink } from 'lucide-react';

import packageMetadata from '../../../../package.json';
import { buildDiagnosticReport, sanitizeLogContent } from '../../../features/logs';
import { runSelfCheck, SelfCheckSection } from '../../../features/self-check';
import { Button, SettingsActionGroup, SettingsCard } from '../../../shared/ui';
import { copyText } from '../../../shared/utils';
import type { AppSettings } from '../../../types';

const ISSUE_URL = 'https://github.com/Audrey-cn/Oria/issues/new';
const MAX_ISSUE_URL_LENGTH = 7600;
const categoryOptions = ['bug', 'connection', 'feature'] as const;

const fieldClass =
  'w-full min-w-0 rounded-md border border-border bg-control px-3 py-2 text-sm text-text-100 outline-none focus:border-accent';
const drawerSummaryClass =
  'flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-text-100 hover:bg-control-hover [&::-webkit-details-marker]:hidden';

function fitIssueText(text: string, limit: number, truncated: string) {
  const encoded = (value: string) => new URLSearchParams({ x: value }).toString().length - 2;
  if (encoded(text) <= limit) return text;
  let remaining = limit - encoded('\n\n' + truncated);
  let prefix = '';
  for (const char of text) {
    remaining -= encoded(char);
    if (remaining < 0) break;
    prefix += char;
  }
  return prefix.trimEnd() + '\n\n' + truncated;
}

async function collectDiagnosticReport(
  settings: AppSettings,
  profile: string | null,
  sensitiveValues: readonly (string | undefined)[]
) {
  const api = window.electronAPI;
  const [version, platform, check, logs, logDirectory] = await Promise.allSettled([
    api?.getAppVersion?.(),
    api?.platformDetect?.getInfo(),
    runSelfCheck(settings, undefined, profile),
    api?.logger?.getRecentLogs(250),
    api?.logger?.getLogDir?.(),
  ]);
  let summary = 'System self-check unavailable.';
  if (check.status === 'fulfilled') {
    const { passed, warnings, failed, skipped } = check.value.summary;
    summary =
      'Passed: ' +
      passed +
      ' | Warnings: ' +
      warnings +
      ' | Failed: ' +
      failed +
      ' | Skipped: ' +
      skipped;
    const issues = check.value.items
      .filter(({ status }) => status === 'warn' || status === 'fail')
      .map(({ id, status }) => '- ' + id + ' (' + status + ')');
    if (issues.length) summary += '\n' + issues.join('\n');
  }
  return buildDiagnosticReport(
    logs.status === 'fulfilled' ? logs.value : undefined,
    (version.status === 'fulfilled' && version.value) || packageMetadata.version,
    (platform.status === 'fulfilled' && platform.value?.os) || navigator.platform || 'unknown',
    summary,
    [...sensitiveValues, logDirectory.status === 'fulfilled' ? logDirectory.value : undefined]
  );
}

export function DiagnosticsFeedbackSection({
  settings,
  labels: t,
  profile = null,
  revealedDrawer,
  renderLogs,
}: {
  settings: AppSettings;
  labels: Record<string, string>;
  profile?: string | null;
  revealedDrawer?: 'logs' | 'self-check';
  renderLogs: () => ReactNode;
}) {
  const [category, setCategory] = useState<(typeof categoryOptions)[number]>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attachDiagnostics, setAttachDiagnostics] = useState(true);
  const [selfCheckOpen, setSelfCheckOpen] = useState(revealedDrawer === 'self-check');
  const [logsOpen, setLogsOpen] = useState(revealedDrawer === 'logs');
  const [lastReveal, setLastReveal] = useState(revealedDrawer);
  if (revealedDrawer !== lastReveal) {
    setLastReveal(revealedDrawer);
    if (revealedDrawer === 'self-check') setSelfCheckOpen(true);
    if (revealedDrawer === 'logs') setLogsOpen(true);
  }
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  async function handleAction(action: 'copy' | 'issue') {
    setBusy(true);
    setStatus('');
    const userName = settings.userName?.trim();
    const sensitiveValues = [
      settings.voiceTranscriptionApiKey,
      userName === 'User' ? undefined : userName,
    ];
    const scrub = (text: string) => sanitizeLogContent(text, sensitiveValues).sanitized;
    try {
      const report =
        action === 'copy' || attachDiagnostics
          ? await collectDiagnosticReport(settings, profile, sensitiveValues)
          : '';
      if (action === 'copy') {
        setStatus((await copyText(report)) ? t.feedbackCopied : t.feedbackCopyFailed);
        return;
      }
      const url = new URL(ISSUE_URL);
      url.searchParams.set('title', scrub(title.trim()));
      const body = ['**' + t.feedbackCategory + '** — ' + t['feedback.category.' + category]];
      const details = scrub(description.trim());
      if (details) body.push(fitIssueText(details, 3600, t.feedbackTruncated));
      if (report) {
        url.searchParams.set('body', body.join('\n\n') + '\n\n');
        body.push(
          fitIssueText(report, MAX_ISSUE_URL_LENGTH - url.href.length, t.feedbackTruncated)
        );
      }
      url.searchParams.set('body', body.join('\n\n'));
      const openExternal = window.electronAPI?.openExternalUrl;
      if (openExternal) {
        const result = await openExternal(url.href);
        if (!result.ok) setStatus(t.feedbackOpenFailed);
      } else {
        window.open(url.href, '_blank', 'noopener,noreferrer');
      }
    } catch {
      setStatus(action === 'copy' ? t.feedbackCopyFailed : t.feedbackOpenFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
      <SettingsCard>
        <form
          className="flex flex-col gap-4 p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void handleAction('issue');
          }}
        >
          <h3 className="text-base font-semibold text-text-100">{t.feedbackTitle}</h3>
          <label className="flex max-w-full flex-col gap-1.5 text-sm text-text-200 sm:w-64">
            {t.feedbackCategory}
            <select
              className={fieldClass}
              value={category}
              onChange={(event) => {
                const value = categoryOptions.find((option) => option === event.target.value);
                if (value) setCategory(value);
              }}
            >
              {categoryOptions.map((option) => (
                <option key={option} value={option}>
                  {t['feedback.category.' + option]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm text-text-200">
            {t.feedbackIssueTitle}
            <input
              className={fieldClass}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              required
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm text-text-200">
            {t.feedbackDescription}
            <textarea
              className={fieldClass + ' min-h-24 resize-y'}
              rows={4}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t.feedbackDescriptionPlaceholder}
            />
          </label>
          <label className="flex w-fit items-center gap-2 text-sm text-text-200">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={attachDiagnostics}
              onChange={(event) => setAttachDiagnostics(event.target.checked)}
            />
            {t.feedbackAttachDiagnostics}
          </label>
          <SettingsActionGroup className="flex-wrap">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void handleAction('copy')}
            >
              <ClipboardCopy size={14} aria-hidden="true" />
              {t.feedbackCopy}
            </Button>
            <Button type="submit" size="sm" disabled={busy || !title.trim()}>
              <ExternalLink size={14} aria-hidden="true" />
              {t.feedbackOpenIssue}
            </Button>
          </SettingsActionGroup>
          {busy || status ? (
            <p role="status" className="text-sm text-text-300">
              {busy ? t.feedbackCollecting : status}
            </p>
          ) : null}
        </form>
      </SettingsCard>

      <SettingsCard>
        <details
          open={selfCheckOpen}
          onToggle={(event) => setSelfCheckOpen(event.currentTarget.open)}
          className="group"
        >
          <summary className={drawerSummaryClass}>
            {t['selfCheck.title']}
            <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="border-t border-border p-4">
            <SelfCheckSection settings={settings} t={t} profile={profile} />
          </div>
        </details>
      </SettingsCard>

      <SettingsCard>
        <details
          open={logsOpen}
          onToggle={(event) => setLogsOpen(event.currentTarget.open)}
          className="group"
        >
          <summary className={drawerSummaryClass}>
            {t.logs}
            <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
          </summary>
          {logsOpen ? <div className="border-t border-border p-4">{renderLogs()}</div> : null}
        </details>
      </SettingsCard>
    </div>
  );
}
