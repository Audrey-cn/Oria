import { useEffect, useMemo, useState } from 'react';

import {
  Button,
  Select,
  SettingsActionGroup,
  SettingsCard,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
import { useOriaCoreMessaging } from '../model/useOriaCoreMessaging';
import { channelsCopy, type ChannelsCopy } from './copy';
import { ChannelPlatformDetail } from './ChannelPlatformDetail';
import { ChannelPlatformPicker } from './ChannelPlatformPicker';
export function OriaCoreChannelsSettingsSection({
  language,
  profiles,
  defaultProfile,
  onDirtyChange,
}: {
  language: AppSettings['language'];
  profiles?: readonly (string | null)[];
  defaultProfile?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const copy: ChannelsCopy = channelsCopy[language === 'zh' ? 'zh' : 'en'];
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const [profile, setProfile] = useState<string | null>(defaultProfile ?? null);
  const [selectedPlatformId, setSelectedPlatformId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const messaging = useOriaCoreMessaging(profile);

  useEffect(() => {
    setNotice('');
  }, [profile]);

  useEffect(() => {
    setProfile(defaultProfile ?? null);
  }, [defaultProfile]);

  useEffect(() => {
    setSelectedPlatformId(null);
  }, [profile]);

  useEffect(() => {
    onDirtyChange?.(false);
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const platforms = useMemo(() => messaging.catalog?.platforms ?? [], [messaging.catalog]);
  const selectedPlatform =
    platforms.find((platform) => platform.id === selectedPlatformId) ?? platforms[0];

  const pendingCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const request of messaging.pairings?.pending ?? []) {
      counts[request.platform] = (counts[request.platform] ?? 0) + 1;
    }
    return counts;
  }, [messaging.pairings]);

  if (!api) {
    return (
      <SettingsSection subtitle={copy.titleDesc}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={copy.unavailable} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const showProfileSelector = Boolean(profiles && profiles.length > 1);

  return (
    <div data-oria-channels-settings className="flex flex-col gap-[var(--settings-section-gap)]">
      <SettingsSection
        subtitle={copy.titleDesc}
        actions={
          <SettingsActionGroup>
            {showProfileSelector ? (
              <div data-channels-profile-select className="w-44">
                <Select
                  aria-label={copy.agent}
                  value={JSON.stringify(profile)}
                  onChange={(value) => {
                    const parsed = JSON.parse(value) as string | null;
                    setProfile(parsed);
                  }}
                  options={profiles!.map((candidate) => ({
                    value: JSON.stringify(candidate),
                    label: candidate ?? copy.agentDefault,
                  }))}
                  className="h-8 text-xs"
                />
              </div>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => void messaging.refresh()}>
              {copy.refresh}
            </Button>
          </SettingsActionGroup>
        }
      >
        <SettingsCard>
          {messaging.loading && messaging.catalog === null ? (
            <SettingsStateRow state="loading" title={copy.loading} />
          ) : messaging.error && messaging.catalog === null ? (
            <SettingsStateRow state="error" title={copy.unavailable} />
          ) : (
            // 频道选择为可搜索下拉（平台 20+，竖排列表高度失控且详情不跟随），
            // 详情卡全宽置于下方；卡片内边距与行原语节奏一致（px-4 py-3）。
            <div className="flex flex-col gap-3 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-text-500">
                  {copy.pendingSummary(messaging.catalog?.pendingPairingCount ?? 0)}
                </p>
                {messaging.stale ? <p className="text-[11px] text-text-500">{copy.stale}</p> : null}
              </div>
              <ChannelPlatformPicker
                platforms={platforms}
                selectedPlatformId={selectedPlatform?.id ?? null}
                pendingCounts={pendingCounts}
                copy={copy}
                onSelect={setSelectedPlatformId}
              />
              {selectedPlatform ? (
                <ChannelPlatformDetail
                  catalog={messaging.catalog!}
                  platform={selectedPlatform}
                  controller={messaging}
                  copy={copy}
                  language={language}
                  onNotice={setNotice}
                />
              ) : (
                <p className="text-xs text-text-500">{copy.noPlatformSelected}</p>
              )}
              <div aria-live="polite" className="min-h-4 text-xs text-text-400">
                {notice}
              </div>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
