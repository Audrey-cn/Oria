import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';

import { SettingsCard, SettingsRow, SettingsRowStack, SettingsSection } from '../../../shared/ui';
import { buildSettingsKeybindingRows } from '../model/keybindings';
import type { MaintenanceSettingsSectionProps } from './section-helpers';
import { ShortcutRow } from './section-helpers';

// 页面形态镜像 Codex 26.818 keyboard-shortcuts 页（搜索框 + 分组行 + kbd 芯片；
// settings.keyboardShortcuts.search.*/noMatches 文案 R1）。数据来自中央真实注册表
// （model/keybindings.ts，每条有代码出处）；重绑定编辑器按登记册 R4 后续批次接入。

export function ShortcutsSettingsSection({ settings, t }: MaintenanceSettingsSectionProps) {
  const language = settings.language === 'zh' ? 'zh' : 'en';
  const rows = useMemo(() => buildSettingsKeybindingRows(language), [language]);
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = normalizedQuery
    ? rows.filter((row) =>
        [row.label, row.description, row.keys, row.groupLabel]
          .join(' ')
          .toLocaleLowerCase()
          .includes(normalizedQuery)
      )
    : rows;
  const groups = Object.entries(
    filtered.reduce<Record<string, typeof filtered>>((acc, row) => {
      (acc[row.groupLabel] ??= []).push(row);
      return acc;
    }, {})
  );
  const searchPlaceholder = t.shortcutsSearchPlaceholder ?? 'Search shortcuts';
  const searchLabel = t.shortcutsSearchLabel ?? 'Search keyboard shortcuts';
  const noMatches = t.shortcutsNoMatches ?? 'No matching shortcuts';

  return (
    <div data-settings-view-registry="shortcuts">
      <SettingsSection>
        <div className="mb-4 flex h-8 items-center gap-2 rounded-full border border-border bg-control/90 px-2.5">
          <Search aria-hidden="true" className="icon-sm shrink-0 text-text-500" />
          <input
            type="text"
            role="searchbox"
            aria-label={searchLabel}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base leading-[18px] text-text-100 outline-none placeholder:text-text-500"
          />
        </div>
        {filtered.length === 0 ? (
          <SettingsCard>
            <SettingsRow
              size="compact"
              title={<span className="font-normal text-text-400">{noMatches}</span>}
            >
              {null}
            </SettingsRow>
          </SettingsCard>
        ) : (
          groups.map(([groupLabel, groupRows]) => (
            <div key={groupLabel} className="mb-6 last:mb-0">
              <div className="mb-2 select-none ps-2 text-base font-medium text-text-500 opacity-75">
                {groupLabel}
              </div>
              <SettingsCard>
                <SettingsRowStack>
                  {groupRows.map((row) => (
                    <ShortcutRow
                      key={row.id}
                      label={row.label}
                      keys={row.keys}
                      description={row.description}
                    />
                  ))}
                </SettingsRowStack>
              </SettingsCard>
            </div>
          ))
        )}
        <SettingsCard>
          <SettingsRowStack>
            <SettingsRow size="compact" title={t.shortcutsCustomizeNote}>
              {null}
            </SettingsRow>
          </SettingsRowStack>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
