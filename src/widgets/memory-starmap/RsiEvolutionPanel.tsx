import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Sparkles, X } from 'lucide-react';
import { RSI_SKILL_PROPOSAL_SESSION_ID } from '../../../electron/shared/rsi';
import type {
  RsiProposal,
  RsiProposalAction,
  RsiReviewSnapshot,
} from '../../types/electron-api-features';
import { safeDate } from './starmapNotes';

const labels = {
  en: {
    title: 'Evolution proposals',
    close: 'Close',
    pending: 'Pending',
    history: 'History',
    archive: 'Archive entries',
    archiveHistory: 'Archive History',
    scan: 'Scan now',
    scanning: 'Scanning…',
    scanned: 'Proposal scan complete.',
    empty: 'No proposals yet.',
    loading: 'Loading proposals…',
    unavailable: 'Proposal review is unavailable.',
    loadError: 'Could not load proposals.',
    scanError: 'Could not scan for proposals.',
    skillLoadError: 'Could not load skill installation status.',
    installSkill: 'Install to Skills',
    installingSkill: 'Installing…',
    skillInstalled: 'Installed to Skills.',
    skillInstallError: 'Could not install the skill. Try again.',
    resolveError:
      'Could not apply this decision. The proposal or routing settings may have changed.',
    accept: 'Accept',
    dismiss: 'Dismiss',
    rollback: 'Roll back',
    accepted: 'Accepted',
    dismissed: 'Dismissed',
    rolledBack: 'Rolled back',
    improved: 'Improved',
    unchanged: 'Unchanged',
    regressed: 'Regressed',
    before: 'Before',
    after: 'After',
    noRule: 'No accepted workflow rule',
    noDraft: 'No skill patch draft',
    currentRoutine: 'Current routine settings',
    sampleCount: (samples: number) => `${samples} samples`,
    'routing-tune': 'Routing tune',
    'workflow-rule': 'Workflow rule',
    'skill-patch': 'Skill patch',
    'routine-tune': 'Routine tune',
    'missing-input': 'Check required inputs before starting.',
    conflict: 'Check for conflicting state before continuing.',
    unsupported: 'Check that the operation is supported before submitting it.',
    'verification-failed': 'Require successful verification before continuing dependent steps.',
    interrupted: 'Check the existing operation state before retrying.',
  },
  zh: {
    title: '演进提案',
    close: '关闭',
    pending: '待审阅',
    history: '审阅记录',
    archive: '归档条目',
    archiveHistory: '审阅记录',
    scan: '立即扫描',
    scanning: '正在扫描…',
    scanned: '提案扫描完成。',
    empty: '暂无提案。',
    loading: '正在加载提案…',
    unavailable: '当前无法审阅提案。',
    loadError: '无法加载提案。',
    scanError: '无法扫描提案。',
    skillLoadError: '无法加载技能安装状态。',
    installSkill: '安装到技能库',
    installingSkill: '正在安装…',
    skillInstalled: '已安装到技能库。',
    skillInstallError: '无法安装技能，请重试。',
    resolveError: '无法保存此决定。提案或路由设置可能已更改。',
    accept: '接受',
    dismiss: '忽略',
    rollback: '回滚',
    accepted: '已接受',
    dismissed: '已忽略',
    rolledBack: '已回滚',
    improved: '已改善',
    unchanged: '无变化',
    regressed: '已退化',
    before: '调整前',
    after: '调整后',
    noRule: '暂无已采纳的工作流规则',
    noDraft: '暂无技能补丁草稿',
    currentRoutine: '当前例行任务设置',
    sampleCount: (samples: number) => `${samples} 个样本`,
    'routing-tune': '路由调优',
    'workflow-rule': '工作流规则',
    'skill-patch': '技能补丁',
    'routine-tune': '例行任务调优',
    'missing-input': '开始前检查必需的输入。',
    conflict: '继续之前检查是否存在状态冲突。',
    unsupported: '提交前确认系统支持此操作。',
    'verification-failed': '验证通过后再继续执行依赖步骤。',
    interrupted: '重试前检查现有操作的状态。',
  },
};

const slotNames = {
  architecture: '架构',
  frontend: '前端',
  coding: '编程',
  docs: '文档',
  fast_utility: '快速工具',
};
const control =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-1 disabled:opacity-50';

const decisionLabel = { accept: 'accepted', dismiss: 'dismissed', rollback: 'rolledBack' } as const;

function describe(proposal: RsiProposal, zh: boolean) {
  const t = zh ? labels.zh : labels.en;
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  const slot = 'slot' in proposal ? (zh ? slotNames[proposal.slot] : proposal.slot) : undefined;
  switch (proposal.kind) {
    case 'routing-tune': {
      const { current, recommended } = proposal.evidence;
      return {
        subject: slot,
        before: proposal.currentTarget,
        after: proposal.recommendedTarget,
        evidence:
          current.successRate !== recommended.successRate
            ? `${zh ? '成功率' : 'Success rate'} ${percent(current.successRate)} → ${percent(recommended.successRate)}`
            : `${zh ? '延迟中位数' : 'Median latency'} ${current.medianLatencyMs} → ${recommended.medianLatencyMs} ms`,
      };
    }
    case 'routine-tune': {
      const { samples, adoptionRate, failureRate } = proposal.evidence;
      return {
        subject: proposal.routineId.slice(0, 12),
        before: t.currentRoutine,
        after: !zh
          ? proposal.rationale
          : proposal.recommendation === 'review-failures'
            ? '下次运行前检查例行任务的前置条件。'
            : '检查运行频率以及任务产出是否仍有用。',
        evidence: zh
          ? `${samples} 次运行 · 采纳率 ${percent(adoptionRate)} · 失败率 ${percent(failureRate)}`
          : `${samples} runs · ${percent(adoptionRate)} adopted · ${percent(failureRate)} failed`,
      };
    }
    case 'workflow-rule':
      if ('series' in proposal.evidence) {
        const { occurrences } = proposal.evidence;
        const review = {
          before: t.noRule,
          evidence: zh
            ? `${occurrences} 次交付通过验证，执行前仍需确认`
            : `${occurrences} verified deliveries · confirmation still required`,
        };
        if ('style' in proposal.evidence) {
          const pretty = proposal.evidence.style === 'pretty';
          return {
            ...review,
            subject: zh ? 'JSON 格式化 · 仅限原项目' : 'JSON formatting · Original workspace only',
            after: zh
              ? pretty
                ? '结构相同时建议缩进换行，方便阅读'
                : '结构相同时建议压缩为单行'
              : pretty
                ? 'Suggest indented, readable output for matching JSON structures'
                : 'Suggest compact, single-line output for matching JSON structures',
          };
        }
        if ('column' in proposal.evidence) {
          const { column } = proposal.evidence;
          return {
            ...review,
            subject: zh ? 'CSV 筛选 · 仅限原项目' : 'CSV filtering · Original workspace only',
            after: zh
              ? `表头相同时建议按 ${column} 列筛选，只保留等于本次指定值的行`
              : `For matching headers, suggest rows where ${column} equals the value in the current request`,
          };
        }
        const { keys, keep } = proposal.evidence;
        return {
          ...review,
          subject: zh ? 'CSV 去重 · 仅限原项目' : 'CSV deduplication · Original workspace only',
          after: zh
            ? `同表头时建议按 ${keys.join(' + ')} 去重，保留${keep === 'first' ? '首' : '末'}条`
            : `Suggest ${keys.join(' + ')}, keep ${keep} for matching headers`,
        };
      }
      if ('failureKind' in proposal.evidence) {
        const { failureKind, occurrences, samples, toolCategory } = proposal.evidence;
        const categories = {
          spreadsheet: '电子表格',
          document: '文档',
          file: '文件',
          shell: '命令',
          test: '测试',
          other: '其他',
          multiple: '多类工具',
        };
        return {
          subject: zh ? categories[toolCategory] : toolCategory,
          before: t.noRule,
          after: t[failureKind],
          evidence: zh
            ? `${samples} 次验证中出现 ${occurrences} 次`
            : `${occurrences} of ${samples} verifications`,
        };
      }
      return {
        subject: slot,
        before: t.noRule,
        after: zh
          ? '检查路由结果后再继续执行依赖步骤。'
          : 'Check the route result before continuing dependent steps.',
        evidence: zh
          ? `${proposal.evidence.samples} 次运行中失败 ${proposal.evidence.occurrences} 次`
          : proposal.rationale,
      };
    case 'skill-patch':
      return {
        subject: `${slot} · ${proposal.target}`,
        before: t.noDraft,
        after: zh
          ? '创建技能草稿，建议在首次尝试前检查输入和前置条件。'
          : 'Create a skill draft to check inputs and prerequisites before the first attempt.',
        evidence: zh
          ? `${proposal.evidence.samples} 次运行中重试 ${proposal.evidence.occurrences} 次`
          : proposal.rationale,
      };
  }
}

export function RsiEvolutionPanel({
  zh,
  refreshKey,
  onDecision,
}: {
  zh: boolean;
  refreshKey: number;
  onDecision?: (message: string) => void;
}) {
  const t = zh ? labels.zh : labels.en;
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<RsiReviewSnapshot>();
  const [skillItems, setSkillItems] = useState<ElectronProposalLedgerItem[]>([]);
  const [installing, setInstalling] = useState<string>();
  const [installError, setInstallError] = useState<string>();
  const [busy, setBusy] = useState<'scan' | 'resolve'>();
  const [error, setError] = useState<
    'loadError' | 'resolveError' | 'scanError' | 'skillLoadError'
  >();
  const [announcement, setAnnouncement] = useState('');
  const load = useCallback(async (scanned?: RsiReviewSnapshot) => {
    const list = window.electronAPI?.rsiListProposals;
    if (!list) return;
    const version = ++request.current;
    try {
      const next = scanned ?? (await list());
      if (version !== request.current) return;
      setSnapshot(next);
      if (
        !next.proposals.some(({ kind, status }) => kind === 'skill-patch' && status === 'accepted')
      ) {
        setSkillItems([]);
        return;
      }
      try {
        const items = await window.electronAPI?.proposalLedger?.list({
          sessionId: RSI_SKILL_PROPOSAL_SESSION_ID,
          kind: 'skill',
        });
        if (version === request.current) {
          setSkillItems(items ?? []);
          setError((previous) => (previous === 'skillLoadError' ? undefined : previous));
        }
      } catch {
        if (version === request.current) setError((previous) => previous ?? 'skillLoadError');
      }
    } catch {
      if (version === request.current) setError((previous) => previous ?? 'loadError');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('keydown', onEscape, true);
    window.addEventListener('pointerdown', onOutside);
    return () => {
      window.removeEventListener('keydown', onEscape, true);
      window.removeEventListener('pointerdown', onOutside);
    };
  }, [close, open]);

  const announce = (message: string) => {
    if (onDecision) onDecision(message);
    else setAnnouncement(message);
  };

  const scan = async () => {
    const scanProposals = window.electronAPI?.rsiScanProposals;
    if (!scanProposals || busy || installing) return;
    setBusy('scan');
    setError(undefined);
    setAnnouncement('');
    try {
      await load(await scanProposals());
      announce(t.scanned);
    } catch {
      setError('scanError');
    } finally {
      setBusy(undefined);
    }
  };

  const resolve = async (id: string, action: RsiProposalAction) => {
    const decide = window.electronAPI?.rsiResolveProposal;
    if (!decide || busy || installing) return;
    setBusy('resolve');
    setError(undefined);
    setAnnouncement('');
    try {
      if (!(await decide(id, action)).ok) setError('resolveError');
      else announce(t[decisionLabel[action]]);
    } catch {
      setError('resolveError');
    } finally {
      await load();
      setBusy(undefined);
    }
  };

  const installSkill = async (item: ElectronProposalLedgerItem) => {
    const ledger = window.electronAPI?.proposalLedger;
    if (!ledger?.apply || busy || installing) return;
    setInstalling(item.id);
    setInstallError(undefined);
    try {
      if (item.status === 'pending') {
        const approved = await ledger.decide(item.id, 'approved');
        if (approved.status !== 'approved') throw new Error('Skill proposal approval failed.');
      }
      const applied = await ledger.apply(item.id);
      if (applied.status !== 'applied') throw new Error('Skill proposal installation failed.');
      request.current++;
      setSkillItems((items) =>
        items.map((candidate) => (candidate.id === item.id ? applied : candidate))
      );
    } catch {
      setInstallError(item.id);
      await load();
    } finally {
      setInstalling(undefined);
    }
  };

  const available = typeof window !== 'undefined' && !!window.electronAPI?.rsiListProposals;
  const pending = snapshot?.proposals.filter(({ status }) => status === 'pending') ?? [];
  const history = snapshot?.proposals.filter(({ status }) => status !== 'pending').reverse() ?? [];
  const archive = snapshot?.archive?.slice().reverse() ?? [];
  const proposalsById = new Map(snapshot?.proposals.map((proposal) => [proposal.id, proposal]));
  const archiveDate = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const renderProposal = (proposal: RsiProposal) => {
    const { subject, before, after, evidence } = describe(proposal, zh);
    const status = proposal.status;
    const skillItem =
      status === 'accepted' && proposal.kind === 'skill-patch'
        ? skillItems.find(
            (item) =>
              item.sessionId === RSI_SKILL_PROPOSAL_SESSION_ID &&
              item.kind === 'skill' &&
              item.stepId === proposal.id
          )
        : undefined;
    const action = (decision: RsiProposalAction) => (
      <button
        type="button"
        className={`${control} ${decision === 'accept' ? 'bg-control' : ''}`}
        disabled={!!busy || !!installing || !window.electronAPI?.rsiResolveProposal}
        onClick={() => void resolve(proposal.id, decision)}
      >
        {t[decision]}
      </button>
    );
    return (
      <li
        key={proposal.id}
        className="space-y-2 rounded-lg border border-border-subtle bg-control/40 p-3"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h4 className="text-sm font-medium">{t[proposal.kind]}</h4>
          {status !== 'pending' && <span className="text-xs text-text-400">{t[status]}</span>}
        </div>
        {subject && <p className="break-all text-xs text-text-400">{subject}</p>}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 rounded-md bg-[var(--oria-starmap-chrome-2)] p-2 text-xs">
          <dl>
            <dt className="mb-1 font-medium text-text-400">{t.before}</dt>
            <dd className="break-words text-text-200">{before}</dd>
          </dl>
          <ArrowRight className="mt-4 text-text-400" size={13} aria-hidden="true" />
          <dl>
            <dt className="mb-1 font-medium text-text-400">{t.after}</dt>
            <dd className="break-words text-text-200">{after}</dd>
          </dl>
        </div>
        {evidence && <p className="text-xs text-text-400">{evidence}</p>}
        {status === 'pending' && (
          <div className="flex justify-end gap-1">
            {action('dismiss')}
            {action('accept')}
          </div>
        )}
        {status === 'accepted' &&
          (proposal.kind === 'workflow-rule' ||
            proposal.kind === 'routine-tune' ||
            (proposal.kind === 'routing-tune' && proposal.previousTarget)) && (
            <div className="flex justify-end">{action('rollback')}</div>
          )}
        {skillItem?.status === 'applied' && (
          <p role="status" className="text-xs text-text-200">
            {t.skillInstalled}
          </p>
        )}
        {skillItem && skillItem.status !== 'applied' && installError === skillItem.id && (
          <p role="alert" className="text-xs text-danger">
            {t.skillInstallError}
          </p>
        )}
        {(skillItem?.status === 'pending' || skillItem?.status === 'approved') &&
          window.electronAPI?.proposalLedger?.apply && (
            <div className="flex justify-end">
              <button
                type="button"
                className={`${control} bg-control`}
                disabled={!!busy || !!installing}
                onClick={() => void installSkill(skillItem)}
              >
                {installing === skillItem.id ? t.installingSkill : t.installSkill}
              </button>
            </div>
          )}
      </li>
    );
  };
  return (
    <div ref={anchor}>
      <button
        type="button"
        ref={trigger}
        aria-label={pending.length ? `${t.title} · ${t.pending} ${pending.length}` : t.title}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t.title}
        className={`starmap-hud-surface ${control} ${pending.length ? 'text-text-100' : 'text-text-300'}`}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          setError(undefined);
          setOpen(true);
          void load();
        }}
      >
        <Sparkles size={14} aria-hidden="true" />
        <span>{t.title}</span>
        {pending.length > 0 && (
          <span className="rounded-full bg-panel px-1.5 tabular-nums">{pending.length}</span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="starmap-hud-surface absolute top-full right-0 z-50 mt-2 flex max-h-[min(640px,calc(100dvh-10rem))] w-[360px] max-w-[calc(100cqw-2rem)] flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel shadow-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-2">
            <div>
              <h2 id={titleId} className="text-sm font-medium">
                {t.title}
              </h2>
            </div>
            <div className="flex items-center gap-1">
              {window.electronAPI?.rsiScanProposals && (
                <button
                  type="button"
                  className={control}
                  disabled={!!busy || !!installing}
                  onClick={() => void scan()}
                >
                  {busy === 'scan' ? t.scanning : t.scan}
                </button>
              )}
              <button type="button" className={control} aria-label={t.close} onClick={close}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="min-h-0 space-y-4 overflow-auto p-4">
            <span role="status" className="sr-only">
              {announcement}
            </span>
            {error && (
              <p role="alert" className="text-sm text-text-200">
                {t[error]}
              </p>
            )}
            {snapshot && (
              <details className="rounded-md border border-border-subtle p-2">
                <summary className="cursor-pointer text-xs text-text-300">
                  {t.archiveHistory}{' '}
                  <span className="text-text-400">
                    {t.archive} · {snapshot.archiveCount}
                  </span>
                </summary>
                {archive.length > 0 ? (
                  <ul className="mt-2 space-y-2">
                    {archive.map((entry) => {
                      const proposal = proposalsById.get(entry.proposalId);
                      const result =
                        'action' in entry
                          ? t[entry.action === 'accept' ? 'accepted' : 'rolledBack']
                          : t[entry.result];
                      const archived = safeDate(entry.timestamp);
                      return (
                        <li key={entry.id} className="space-y-0.5 text-xs">
                          <p className="break-words text-text-200">
                            {proposal ? t[proposal.kind] : entry.proposalId} · {result}
                          </p>
                          <p className="text-text-400">
                            <time dateTime={archived?.toISOString()}>
                              {archived ? archiveDate.format(archived) : '—'}
                            </time>
                            {' · '}
                            {t.sampleCount(entry.samples)}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-text-400">{t.empty}</p>
                )}
              </details>
            )}
            {!available && <p className="text-sm text-text-300">{t.unavailable}</p>}
            {available && !error && !snapshot && (
              <p role="status" className="text-sm text-text-300">
                {t.loading}
              </p>
            )}
            {snapshot?.proposals.length === 0 && <p className="text-sm text-text-300">{t.empty}</p>}
            {[
              { title: t.pending, rows: pending },
              { title: t.history, rows: history },
            ].map(
              ({ title, rows }) =>
                rows.length > 0 && (
                  <section key={title}>
                    <h3 className="mb-2 text-xs font-medium text-text-300">
                      {title} · {rows.length}
                    </h3>
                    <ul className="space-y-2">{rows.map(renderProposal)}</ul>
                  </section>
                )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
