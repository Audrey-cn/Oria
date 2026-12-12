import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Filter,
  HelpCircle,
  Play,
  RefreshCw,
  Search,
  SkipForward,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
import type {
  SelfCheckCategory,
  SelfCheckFilter,
  SelfCheckItem,
  SelfCheckReport,
  SelfCheckRunState,
  SelfCheckStatus,
} from '../model/types';
import { runSelfCheck } from '../model';

interface SelfCheckSectionProps {
  settings: AppSettings;
  t: Record<string, string>;
  profile?: string | null;
}

const statusConfig: Record<
  SelfCheckStatus,
  { icon: typeof CheckCircle2; color: string; bg: string; labelKey: string }
> = {
  pass: {
    icon: CheckCircle2,
    color: 'text-success',
    bg: 'bg-success/10',
    labelKey: 'selfCheck.status.pass',
  },
  fail: {
    icon: XCircle,
    color: 'text-danger',
    bg: 'bg-danger/10',
    labelKey: 'selfCheck.status.fail',
  },
  warn: {
    icon: AlertCircle,
    color: 'text-warning',
    bg: 'bg-warning/10',
    labelKey: 'selfCheck.status.warn',
  },
  skip: {
    icon: SkipForward,
    color: 'text-text-400',
    bg: 'bg-control',
    labelKey: 'selfCheck.status.skip',
  },
};

const categoryLabelKeys: Record<SelfCheckCategory, string> = {
  system: 'selfCheck.category.system',
  electron: 'selfCheck.category.electron',
  ipc: 'selfCheck.category.ipc',
  database: 'selfCheck.category.database',
  provider: 'selfCheck.category.provider',
  filesystem: 'selfCheck.category.filesystem',
  performance: 'selfCheck.category.performance',
  security: 'selfCheck.category.security',
  agent: 'selfCheck.category.agent',
  connections: 'selfCheck.category.connections',
};

const categoryOrder: SelfCheckCategory[] = [
  'system',
  'electron',
  'ipc',
  'database',
  'filesystem',
  'provider',
  'performance',
  'security',
  'agent',
  'connections',
];

function translate(t: Record<string, string>, key: string, fallback: string) {
  return t[key] ?? fallback;
}

type FixState = 'idle' | 'fixing' | 'fixed' | 'fix-failed';

function SelfCheckDetail({
  item,
  t,
  fixState,
  fixMessage,
  onFix,
}: {
  item: SelfCheckItem;
  t: Record<string, string>;
  fixState: FixState;
  fixMessage: string;
  onFix: () => void;
}) {
  const cfg = statusConfig[item.status];
  const Icon = cfg.icon;
  const canFix = item.fixFn && (item.status === 'fail' || item.status === 'warn');
  return (
    <SettingsRow
      layout="stack"
      title={item.name}
      description={item.description}
      icon={<Icon aria-hidden="true" className={`icon-sm ${cfg.color}`} />}
    >
      <div className="flex flex-col gap-2 text-sm leading-[18px] text-text-300">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-medium ${cfg.color}`}>
            {translate(t, cfg.labelKey, item.status)}
          </span>
          {item.durationMs !== undefined ? (
            <span className="text-xs text-text-500 tabular-nums">
              {item.durationMs < 1 ? '<1ms' : `${Math.round(item.durationMs)}ms`}
            </span>
          ) : null}
        </div>
        <p className="break-words">{item.detail}</p>
        {item.suggestion ? (
          <div className="flex items-start gap-1.5 rounded-md border border-border-subtle bg-control/40 px-2 py-1.5">
            <HelpCircle aria-hidden="true" className="icon-xs mt-0.5 shrink-0 text-text-400" />
            <p className="text-sm leading-[18px] text-text-400">{item.suggestion}</p>
          </div>
        ) : null}
        {fixState === 'fixed' ? (
          <div className="flex items-start gap-1.5 rounded-md border border-success/30 bg-success/10 px-2 py-1.5">
            <CheckCircle2 aria-hidden="true" className="icon-xs mt-0.5 shrink-0 text-success" />
            <p className="text-sm leading-[18px] text-success">{fixMessage}</p>
          </div>
        ) : fixState === 'fix-failed' ? (
          <div className="flex items-start gap-1.5 rounded-md border border-danger/30 bg-danger/10 px-2 py-1.5">
            <XCircle aria-hidden="true" className="icon-xs mt-0.5 shrink-0 text-danger" />
            <p className="text-sm leading-[18px] text-danger">{fixMessage}</p>
          </div>
        ) : null}
        {canFix && fixState === 'idle' ? (
          <button
            type="button"
            onClick={onFix}
            className="mt-1 flex w-fit items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg hover:bg-accent-hover"
          >
            <Wrench aria-hidden="true" className="icon-xs" />
            {translate(t, 'selfCheck.fix', 'Fix')}
          </button>
        ) : fixState === 'fixing' ? (
          <button
            type="button"
            disabled
            className="mt-1 flex w-fit items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg opacity-60"
          >
            <RefreshCw aria-hidden="true" className="icon-xs animate-spin" />
            {translate(t, 'selfCheck.fixing', 'Fixing...')}
          </button>
        ) : null}
      </div>
    </SettingsRow>
  );
}

function SummaryBar({ report, t }: { report: SelfCheckReport; t: Record<string, string> }) {
  const state =
    !report.ok || report.summary.failed > 0
      ? 'fail'
      : report.summary.warnings > 0 || report.summary.skipped > 0
        ? 'warning'
        : 'pass';
  const T =
    state === 'pass' ? 'text-success' : state === 'warning' ? 'text-warning' : 'text-danger';
  const B =
    state === 'pass'
      ? 'border-success/30 bg-success/5'
      : state === 'warning'
        ? 'border-warning/30 bg-warning/5'
        : 'border-danger/30 bg-danger/5';
  const SummaryIcon = state === 'pass' ? CheckCircle2 : state === 'warning' ? AlertCircle : XCircle;
  return (
    <SettingsCard className={B}>
      <SettingsRowStack>
        <SettingsRow
          className="max-md:flex-col max-md:items-stretch max-md:gap-3"
          title={
            <span data-self-check-summary={state} className={T}>
              {state === 'pass'
                ? translate(t, 'selfCheck.allPassed', 'All passed')
                : state === 'warning'
                  ? translate(t, 'selfCheck.reviewRecommended', 'Review recommended')
                  : translate(t, 'selfCheck.issuesFound', 'Issues found')}
            </span>
          }
          description={new Date(report.timestamp).toLocaleTimeString()}
          icon={<SummaryIcon aria-hidden="true" className={`icon-sm ${T}`} />}
        >
          <div className="flex flex-wrap items-center gap-3 text-xs text-text-400">
            <span className="flex items-center gap-1">
              <CheckCircle2 size={12} className="text-success" />{' '}
              {translate(t, 'selfCheck.status.pass', 'Pass')} {report.summary.passed}
            </span>
            <span className="flex items-center gap-1">
              <XCircle size={12} className="text-danger" />{' '}
              {translate(t, 'selfCheck.status.fail', 'Fail')} {report.summary.failed}
            </span>
            <span className="flex items-center gap-1">
              <AlertCircle size={12} className="text-warning" />{' '}
              {translate(t, 'selfCheck.status.warn', 'Warn')} {report.summary.warnings}
            </span>
            <span className="flex items-center gap-1">
              <SkipForward size={12} className="text-text-400" />{' '}
              {translate(t, 'selfCheck.status.skip', 'Skip')} {report.summary.skipped}
            </span>
          </div>
        </SettingsRow>
      </SettingsRowStack>
    </SettingsCard>
  );
}

function FilterBar({
  filter,
  onChange,
  report,
  t,
}: {
  filter: SelfCheckFilter;
  onChange: (f: SelfCheckFilter) => void;
  report: SelfCheckReport;
  t: Record<string, string>;
}) {
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: report.items.length };
    for (const s of ['pass', 'fail', 'warn', 'skip'] as SelfCheckStatus[]) {
      counts[s] = report.items.filter((i) => i.status === s).length;
    }
    return counts;
  }, [report]);

  const statusOptions: Array<{ value: SelfCheckFilter['status']; label: string; cls?: string }> = [
    {
      value: 'attention',
      label: translate(t, 'selfCheck.needsAttention', 'Needs attention'),
    },
    { value: 'all', label: `${translate(t, 'selfCheck.status.all', 'All')} (${statusCounts.all})` },
    {
      value: 'fail',
      label: `${translate(t, 'selfCheck.status.fail', 'Fail')} (${statusCounts.fail})`,
      cls: 'text-danger',
    },
    {
      value: 'warn',
      label: `${translate(t, 'selfCheck.status.warn', 'Warn')} (${statusCounts.warn})`,
      cls: 'text-warning',
    },
    {
      value: 'pass',
      label: `${translate(t, 'selfCheck.status.pass', 'Pass')} (${statusCounts.pass})`,
      cls: 'text-success',
    },
    {
      value: 'skip',
      label: `${translate(t, 'selfCheck.status.skip', 'Skip')} (${statusCounts.skip})`,
      cls: 'text-text-400',
    },
  ];

  return (
    <SettingsActionGroup className="flex-1 flex-wrap">
      <Filter size={14} className="text-text-400" />
      {statusOptions.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange({ ...filter, status: opt.value })}
          className={`rounded-md px-2 py-1 text-xs transition-colors ${
            filter.status === opt.value
              ? 'bg-accent/20 text-accent'
              : 'text-text-400 hover:bg-control-hover'
          }`}
        >
          {opt.label}
        </button>
      ))}
      <div className="relative ml-auto">
        <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-400" />
        <input
          type="text"
          value={filter.search}
          onChange={(e) => onChange({ ...filter, search: e.target.value })}
          placeholder={translate(t, 'selfCheck.searchPlaceholder', 'Search checks...')}
          className="h-7 w-44 rounded-md border border-border bg-panel pl-6 pr-2 text-xs outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20"
        />
      </div>
    </SettingsActionGroup>
  );
}

function ExportButton({ report, t }: { report: SelfCheckReport; t: Record<string, string> }) {
  const handleExport = useCallback(() => {
    const lines = [
      '=== Self-Check Report ===',
      `Time: ${report.timestamp}`,
      `Result: ${report.ok ? 'PASS' : 'FAIL'}`,
      `Pass: ${report.summary.passed} | Fail: ${report.summary.failed} | Warn: ${report.summary.warnings} | Skip: ${report.summary.skipped}`,
      '',
      ...report.items.map((item) => {
        const st = item.status.toUpperCase().padEnd(5);
        const dur = item.durationMs != null ? `${Math.round(item.durationMs)}ms` : '-';
        return `[${st}] ${item.name} (${dur}) - ${item.detail}`;
      }),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `self-check-${report.timestamp.slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [report]);

  return (
    <button
      type="button"
      onClick={handleExport}
      className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
    >
      <Download size={12} />
      {translate(t, 'selfCheck.export', 'Export')}
    </button>
  );
}

export function SelfCheckSection({ settings, t, profile }: SelfCheckSectionProps) {
  const [runState, setRunState] = useState<SelfCheckRunState>('idle');
  const [report, setReport] = useState<SelfCheckReport | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [filter, setFilter] = useState<SelfCheckFilter>({
    status: 'attention',
    category: 'all',
    search: '',
  });
  const mountedRef = useRef(true);
  const runGenerationRef = useRef(0);
  const isRunning = runState === 'running';
  const [fixStates, setFixStates] = useState<Record<string, FixState>>({});
  const [fixMessages, setFixMessages] = useState<Record<string, string>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runGenerationRef.current += 1;
    };
  }, []);

  const handleRun = useCallback(async () => {
    const generation = ++runGenerationRef.current;
    setRunState('running');
    setReport(null);
    setProgress({ current: 0, total: 0 });
    setFilter({ status: 'attention', category: 'all', search: '' });
    setFixStates({});
    setFixMessages({});
    try {
      const result = await runSelfCheck(
        settings,
        (cur, total) => {
          if (mountedRef.current && runGenerationRef.current === generation) {
            setProgress({ current: cur, total });
          }
        },
        profile
      );
      if (!mountedRef.current || runGenerationRef.current !== generation) return;
      setReport(result);
      setRunState('completed');
    } catch (error) {
      if (!mountedRef.current || runGenerationRef.current !== generation) return;
      setRunState('error');
      console.error('[SelfCheck]', error);
    }
  }, [settings, profile]);

  const handleFix = useCallback(
    async (itemId: string) => {
      const item = report?.items.find((i) => i.id === itemId);
      if (!item?.fixFn) return;
      setFixStates((prev) => ({ ...prev, [itemId]: 'fixing' }));
      setFixMessages((prev) => ({ ...prev, [itemId]: '' }));
      try {
        const result = await item.fixFn();
        if (result.success) {
          setFixStates((prev) => ({ ...prev, [itemId]: 'fixed' }));
        } else {
          setFixStates((prev) => ({ ...prev, [itemId]: 'fix-failed' }));
        }
        setFixMessages((prev) => ({ ...prev, [itemId]: result.message }));
      } catch {
        setFixStates((prev) => ({ ...prev, [itemId]: 'fix-failed' }));
        setFixMessages((prev) => ({
          ...prev,
          [itemId]: translate(t, 'selfCheck.fixError', 'An error occurred during fix.'),
        }));
      }
    },
    [report, t]
  );

  const progressPercent = (progress.current / Math.max(progress.total, 1)) * 100;

  const filteredItems = useMemo(() => {
    if (!report) return [];
    let items = report.items;
    if (filter.status === 'attention') {
      items = items.filter((i) => i.status === 'warn' || i.status === 'fail');
    } else if (filter.status !== 'all') {
      items = items.filter((i) => i.status === filter.status);
    }
    if (filter.search) {
      const q = filter.search.toLowerCase();
      items = items.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q) ||
          i.detail.toLowerCase().includes(q)
      );
    }
    return items;
  }, [report, filter]);

  return (
    <section data-self-check-section className="space-y-6">
      <SettingsActionGroup className="justify-end">
        <button
          type="button"
          onClick={handleRun}
          disabled={isRunning}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
        >
          {isRunning ? (
            <>
              <RefreshCw aria-hidden="true" className="icon-xs animate-spin" />
              {translate(t, 'selfCheck.running', 'Running')}
            </>
          ) : (
            <>
              <Play aria-hidden="true" className="icon-xs" />
              {translate(t, 'selfCheck.run', 'Run check')}
            </>
          )}
        </button>
      </SettingsActionGroup>

      {isRunning && (
        <SettingsCard>
          <SettingsRowStack>
            <SettingsStateRow
              state="loading"
              title={translate(t, 'selfCheck.checking', 'Checking...')}
              description={`${progress.current}/${progress.total} · ${Math.round(progressPercent)}%`}
            />
          </SettingsRowStack>
        </SettingsCard>
      )}

      {report && (
        <div className="space-y-4">
          <SummaryBar report={report} t={t} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FilterBar filter={filter} onChange={setFilter} report={report} t={t} />
            <SettingsActionGroup>
              {report.items.some((i) => i.fixFn && (i.status === 'fail' || i.status === 'warn')) ? (
                <button
                  type="button"
                  onClick={() => {
                    for (const item of report.items) {
                      if (item.fixFn && (item.status === 'fail' || item.status === 'warn')) {
                        void handleFix(item.id);
                      }
                    }
                  }}
                  className="flex h-7 items-center gap-1 rounded-md border border-accent/50 bg-accent/10 px-2 text-xs text-accent hover:bg-accent/20"
                >
                  <Wrench size={12} />
                  {translate(t, 'selfCheck.fixAll', 'Fix All')}
                </button>
              ) : null}
              <ExportButton report={report} t={t} />
            </SettingsActionGroup>
          </div>
        </div>
      )}

      {report && filteredItems.length > 0 && (
        <div className="space-y-4">
          {categoryOrder.map((category) => {
            const items = filteredItems.filter((item) => item.category === category);
            if (items.length === 0) return null;
            const passed = items.filter((i) => i.status === 'pass').length;
            return (
              <div key={category} data-self-check-category>
                <SettingsSection
                  title={translate(t, categoryLabelKeys[category], category)}
                  actions={
                    <span className="flex items-center gap-1 text-sm text-text-500 tabular-nums">
                      {passed}/{items.length}
                      {passed === items.length ? (
                        <CheckCircle2 aria-hidden="true" className="icon-xs text-success" />
                      ) : (
                        <AlertCircle aria-hidden="true" className="icon-xs text-warning" />
                      )}
                    </span>
                  }
                >
                  <SettingsCard>
                    <SettingsRowStack>
                      {items.map((item) => (
                        <SelfCheckDetail
                          key={item.id}
                          item={item}
                          t={t}
                          fixState={fixStates[item.id] ?? 'idle'}
                          fixMessage={fixMessages[item.id] ?? ''}
                          onFix={() => handleFix(item.id)}
                        />
                      ))}
                    </SettingsRowStack>
                  </SettingsCard>
                </SettingsSection>
              </div>
            );
          })}
        </div>
      )}

      {report && filteredItems.length === 0 && (
        <SettingsCard>
          <SettingsRowStack>
            <SettingsStateRow
              state="empty"
              title={
                filter.status === 'attention' && !filter.search
                  ? translate(t, 'selfCheck.noIssues', 'No warnings or failures.')
                  : translate(t, 'selfCheck.noMatches', 'No matching checks.')
              }
            />
          </SettingsRowStack>
        </SettingsCard>
      )}

      {runState === 'error' && (
        <SettingsCard>
          <SettingsRowStack>
            <SettingsStateRow
              state="error"
              title={translate(t, 'selfCheck.failedTitle', 'Self-check failed')}
              description={translate(
                t,
                'selfCheck.failedDescription',
                'An unexpected error occurred. Check the console for details.'
              )}
              action={
                <button
                  type="button"
                  onClick={handleRun}
                  className="rounded-md bg-accent px-3 py-1.5 text-xs text-accent-fg hover:bg-accent-hover"
                >
                  {translate(t, 'selfCheck.retry', 'Retry')}
                </button>
              }
            />
          </SettingsRowStack>
        </SettingsCard>
      )}

      {runState === 'idle' && !report && (
        <SettingsCard>
          <SettingsRowStack>
            <SettingsStateRow
              state="empty"
              title={translate(
                t,
                'selfCheck.idleHint',
                'Click Run check to start the system self-check.'
              )}
            />
          </SettingsRowStack>
        </SettingsCard>
      )}
    </section>
  );
}
