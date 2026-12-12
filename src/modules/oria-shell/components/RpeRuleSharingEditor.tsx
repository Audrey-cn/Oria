import { useEffect, useRef, useState } from 'react';
import type {
  RpeProposalReview,
  RpeRuleSharing,
  RpeWorkflowApi,
} from '../../../../electron/shared/rpe-workflow';
import { getBotDisplayNames } from '../../../shared/lib/botAppearance';
import { Button, Select } from '../../../shared/ui';

type Recipient = RpeRuleSharing['recipients'][number];
type Props = Required<Pick<RpeWorkflowApi, 'getRuleSharing' | 'setRuleSharing'>> & {
  review: RpeProposalReview;
  zh: boolean;
  onCancel(): void;
  onSaved(shared: boolean): void;
};

function describeRule(rule: string, zh: boolean) {
  if (rule === 'json.normalize · pretty')
    return zh ? 'JSON 格式化 · 缩进换行' : 'JSON · Pretty-print';
  if (rule === 'json.normalize · minify') return zh ? 'JSON 格式化 · 压缩为单行' : 'JSON · Minify';
  return rule
    .replace(
      /^tabular\.deduplicate · /,
      zh ? 'CSV 去重 · 保留首条 · ' : 'CSV · Keep first row per '
    )
    .replace(/^tabular\.filter · /, zh ? 'CSV 筛选 · ' : 'CSV · Filter by ');
}

export function RpeRuleSharingEditor({
  review,
  zh,
  getRuleSharing,
  setRuleSharing,
  onCancel,
  onSaved,
}: Props) {
  const [reload, setReload] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    review: RpeProposalReview;
    reload: number;
    catalog: RpeRuleSharing | null;
    failed: boolean;
  }>();
  const [draft, setDraft] = useState<Recipient>();
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    void Promise.resolve()
      .then(() => getRuleSharing(review.operationId))
      .catch(() => null)
      .then((catalog) => {
        if (!current) return;
        const names = getBotDisplayNames(catalog?.recipients.map((item) => item.profile) ?? []);
        const labeled = catalog && {
          ...catalog,
          recipients: catalog.recipients.map((item) => ({
            ...item,
            name: names.get(item.profile) ?? item.name,
          })),
        };
        setSnapshot((previous) => ({
          review,
          reload,
          catalog: labeled ?? previous?.catalog ?? null,
          failed: !catalog,
        }));
      });
    return () => {
      current = false;
    };
  }, [getRuleSharing, review, reload]);

  const loading = snapshot?.review !== review || snapshot.reload !== reload;
  const catalog = snapshot?.catalog;
  const disabled = saving || loading || snapshot?.failed;
  const candidates = catalog?.recipients ?? [];
  // With no other public identifier, a duplicate name cannot safely identify a recipient.
  const labels = candidates.map(({ name }) => name.trim().normalize('NFKC').toLowerCase());
  const recipients = candidates.filter((_, index) => {
    const label = labels[index];
    return label && labels.indexOf(label) === labels.lastIndexOf(label);
  });
  const ambiguous = recipients.length !== candidates.length;
  // The saved grant can still be revoked when its profile has left the live catalog.
  const hasGrant = !!catalog && (catalog.sharedWith !== null || review.sharedRule === true);
  const active = recipients.find((partner) => partner.profile === catalog?.sharedWith);
  // Match the exact catalog entry, never its position, display name or a recycled profile.
  const choice = draft ?? active;
  const index = recipients.findIndex(
    (partner) =>
      partner.token === choice?.token &&
      partner.profile === choice.profile &&
      partner.name === choice.name
  );
  const selected = recipients[index];
  const unavailable = (draft && !selected) || (hasGrant && !active);
  const needsReload = ambiguous || unavailable || !recipients.length;

  async function save(recipientToken: string | null) {
    if (!catalog || disabled) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      const ok = await setRuleSharing({
        operationId: review.operationId,
        revision: catalog.revision,
        recipientToken,
      });
      if (!mounted.current) return;
      if (ok) onSaved(recipientToken !== null);
      else setSaveFailed(true);
    } catch {
      if (mounted.current) setSaveFailed(true);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <div
      role="group"
      aria-busy={loading || saving}
      aria-label={zh ? '规则分享' : 'Rule sharing'}
      className="flex w-full min-w-0 max-w-full flex-col gap-2 rounded-[var(--oria-card-radius)] border border-[var(--oria-card-border)] bg-[var(--oria-card-surface)] p-[var(--oria-card-padding)] text-xs text-text-400"
    >
      {catalog && (
        <>
          <strong className="break-words font-medium text-text-200">
            {describeRule(catalog.rule, zh)}
          </strong>
          <p>
            {zh
              ? '仅分享这次验证的规则参数，不分享文件、行数据或执行权限。在同一项目中，对选定的伙伴说“沿用分享的规则”，执行前仍需确认。'
              : 'Only rule parameters are shared. Files, row values and permission to run stay private. Ask the selected partner to “use the shared rule” in the same project. Runs still require confirmation.'}
          </p>
          <p>
            {zh
              ? '分享只对本次回执有效。新验证取代这张回执、撤回规则或验证满 90 天后，分享失效。'
              : 'Sharing ends when a newer verification replaces this receipt, the rule is withdrawn or 90 days have passed since verification.'}
          </p>
          {active && (
            <p>
              {zh
                ? `当前分享给 ${active.name}，保存后会替换原伙伴。`
                : `Currently shared with ${active.name}. Saving replaces this partner.`}
            </p>
          )}
          <Select
            aria-label={zh ? '分享给伙伴' : 'Share with partner'}
            className="rounded-[var(--oria-card-radius-inner)]"
            placeholder={
              draft && !selected
                ? zh
                  ? `${draft.name}（不可用）`
                  : `${draft.name} (unavailable)`
                : zh
                  ? '选择一位伙伴'
                  : 'Choose a partner'
            }
            options={recipients.map(({ name }, i) => ({ value: String(i), label: name }))}
            value={index < 0 ? '' : String(index)}
            onChange={(value) => setDraft(value ? recipients[Number(value)] : undefined)}
            disabled={disabled || !recipients.length}
          />
          {needsReload && (
            <p role="status">
              {ambiguous
                ? zh
                  ? '已隐藏重名或未命名的伙伴。请给伙伴设置不同的名称，再重新加载。'
                  : 'Partners with missing or duplicate names are hidden. Give them distinct names, then reload.'
                : unavailable
                  ? zh
                    ? '原伙伴暂不可用。请重新加载或选择其他伙伴。'
                    : 'Partner unavailable. Reload or choose another partner.'
                  : zh
                    ? '暂无可选伙伴。添加伙伴后请重新加载。'
                    : 'No partners available. Add a partner, then reload.'}
            </p>
          )}
        </>
      )}
      {loading ? (
        <p role="status">{zh ? '正在读取分享设置…' : 'Loading sharing settings…'}</p>
      ) : snapshot?.failed || saveFailed ? (
        <p role="alert">
          {zh
            ? '未能读取或更新分享，请重新加载后重试。'
            : 'Could not read or update sharing. Reload and try again.'}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 [&_button]:h-[var(--oria-card-action-height)] [&_button]:rounded-[var(--oria-card-radius-control)]">
        {catalog && (
          <Button
            size="sm"
            disabled={disabled || !selected || selected === active}
            onClick={() => void save(selected.token)}
          >
            {zh ? '保存分享' : 'Save sharing'}
          </Button>
        )}
        {hasGrant && (
          <Button size="sm" variant="danger" disabled={disabled} onClick={() => void save(null)}>
            {zh ? '停止分享' : 'Stop sharing'}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {zh ? '取消' : 'Cancel'}
        </Button>
        {!loading && (snapshot?.failed || saveFailed || needsReload) && (
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setSaveFailed(false);
              setReload((value) => value + 1);
            }}
          >
            {zh ? '重新加载' : 'Reload'}
          </Button>
        )}
      </div>
    </div>
  );
}
