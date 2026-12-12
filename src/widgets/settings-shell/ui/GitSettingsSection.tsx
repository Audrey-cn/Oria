import { useCallback, useState } from 'react';

import {
  Button,
  SettingsCard,
  SettingsField,
  SettingsRowStack,
  SettingsSection,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';

// 镜像自 Codex v26.818.41509 git-settings 页（settings.git.* 文案 R1 逐字）。
// 分支前缀用于工作树分支；草稿 PR 为创建默认值；提交/PR 指引用于对应编辑对话框。

export function GitSettingsSection({
  settings,
  t,
  onUpdate,
  onActionError,
}: {
  settings: AppSettings;
  t: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
  onActionError: (message: string) => void;
}) {
  const [prefixDraft, setPrefixDraft] = useState(settings.gitBranchPrefix);
  const [saved, setSaved] = useState(false);
  const [commitDraft, setCommitDraft] = useState(settings.gitCommitInstructions);
  const [prDraft, setPrDraft] = useState(settings.gitPrInstructions);
  const normalized = prefixDraft.trim();
  const dirty = normalized !== settings.gitBranchPrefix;
  // 前缀格式：段内仅字母数字._-，段间以 / 分隔，且必须以 / 结尾（'oria/'、
  // 'team/feat/' 合法）。字符类不可包含结尾斜杠本身——否则默认值 oria/ 会
  // 被误判 invalid，红色报错常驻且保存按钮恒禁用。
  const invalid = normalized !== '' && !/^[a-z0-9._-]+(\/[a-z0-9._-]+)*\/$/i.test(normalized);

  const savePrefix = useCallback(() => {
    if (invalid) return;
    onUpdate({ gitBranchPrefix: normalized === '' ? 'oria/' : normalized });
    setSaved(true);
    onActionError('');
    window.setTimeout(() => setSaved(false), 2000);
  }, [invalid, normalized, onActionError, onUpdate]);

  const saveCommitInstructions = useCallback(() => {
    onUpdate({ gitCommitInstructions: commitDraft });
    onActionError('');
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  }, [commitDraft, onActionError, onUpdate]);

  const savePrInstructions = useCallback(() => {
    onUpdate({ gitPrInstructions: prDraft });
    onActionError('');
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  }, [prDraft, onActionError, onUpdate]);

  return (
    <div data-settings-view="git">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        {/* 分支前缀 + 草稿 PR */}
        <SettingsSection>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.gitBranchPrefix}
                description={t.gitBranchPrefixDesc}
                rowId="git.branch-prefix"
              >
                <div className="flex w-full items-center justify-end gap-2">
                  <input
                    value={prefixDraft}
                    onChange={(event) => {
                      setPrefixDraft(event.target.value);
                      setSaved(false);
                    }}
                    placeholder={t.gitBranchPrefixPlaceholder ?? 'oria/'}
                    aria-label={t.gitBranchPrefix}
                    className="h-8 w-40 rounded-md border border-border bg-control px-2.5 text-sm text-text-100 outline-none focus:border-accent/50"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    data-git-prefix-save
                    disabled={!dirty || invalid}
                    onClick={savePrefix}
                  >
                    {t.save ?? 'Save'}
                  </Button>
                </div>
              </SettingsField>
              {saved ? (
                <div className="px-4 pb-3 text-sm leading-[18px] text-status-success">
                  {t.gitBranchPrefixSaved}
                </div>
              ) : null}
              {invalid ? (
                <div className="px-4 pb-3 text-sm leading-[18px] text-danger">
                  {t.gitBranchPrefixError}
                </div>
              ) : null}
              <SettingsField
                title={t.gitCreateDraftPrDefault}
                description={t.gitCreateDraftPrDefaultDesc}
                rowId="git.create-draft-pr"
              >
                <Toggle
                  checked={settings.gitCreateDraftPrDefault}
                  onChange={(checked) => onUpdate({ gitCreateDraftPrDefault: checked })}
                  aria-label={t.gitCreateDraftPrDefault}
                />
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        {/* 提交说明 */}
        <SettingsSection title={t.gitCommitInstructions}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.gitCommitInstructions}
                description={t.gitCommitInstructionsDesc}
                rowId="git.commit-instructions"
                layout="stack"
              >
                <div className="flex items-end gap-2">
                  <textarea
                    value={commitDraft}
                    onChange={(e) => setCommitDraft(e.target.value)}
                    placeholder={t.gitCommitInstructionsPlaceholder}
                    rows={3}
                    className="w-full rounded-md border border-border bg-control px-3 py-2 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={commitDraft === settings.gitCommitInstructions}
                    onClick={saveCommitInstructions}
                  >
                    {t.save ?? 'Save'}
                  </Button>
                </div>
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        {/* PR 说明 */}
        <SettingsSection title={t.gitPrInstructions}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.gitPrInstructions}
                description={t.gitPrInstructionsDesc}
                rowId="git.pr-instructions"
                layout="stack"
              >
                <div className="flex items-end gap-2">
                  <textarea
                    value={prDraft}
                    onChange={(e) => setPrDraft(e.target.value)}
                    placeholder={t.gitPrInstructionsPlaceholder}
                    rows={3}
                    className="w-full rounded-md border border-border bg-control px-3 py-2 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={prDraft === settings.gitPrInstructions}
                    onClick={savePrInstructions}
                  >
                    {t.save ?? 'Save'}
                  </Button>
                </div>
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
