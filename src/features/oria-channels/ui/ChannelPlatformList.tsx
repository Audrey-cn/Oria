import { MessageCircle } from 'lucide-react';
import { ConnectorBrandIcon } from '../../../shared/ui/BrandServiceIcons';
import type { ChannelsCopy } from './copy';
import {
  channelStatusTone,
  type OriaCoreMessagingPlatform,
  type OriaCoreChannelStatusTone,
} from '../model/types';

const TONE_DOT_CLASS: Record<OriaCoreChannelStatusTone, string> = {
  success: 'bg-success',
  danger: 'bg-danger',
  warning: 'bg-warning',
  muted: 'bg-text-500',
};

export function statusLabelFor(platform: OriaCoreMessagingPlatform, copy: ChannelsCopy): string {
  if (!platform.enabled) return copy.stateDisabled;
  if (platform.state === 'connected') return copy.stateConnected;
  const localized = platform.state ? copy.stateText[platform.state] : undefined;
  return localized ?? platform.state ?? copy.stateLabel;
}

export function ChannelStatusDot({ platform }: { platform: OriaCoreMessagingPlatform }) {
  const tone = channelStatusTone(platform);
  return (
    <span
      aria-hidden="true"
      data-channel-tone={tone}
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT_CLASS[tone]}`}
    />
  );
}

export function ChannelPlatformIcon({ platform }: { platform: OriaCoreMessagingPlatform }) {
  return (
    <ConnectorBrandIcon
      id={platform.id}
      name={platform.name}
      size={18}
      fallback={<MessageCircle size={18} className="shrink-0 text-text-400" aria-hidden="true" />}
    />
  );
}

export function ChannelPlatformList({
  platforms,
  selectedPlatformId,
  pendingCounts,
  copy,
  onSelect,
}: {
  platforms: OriaCoreMessagingPlatform[];
  selectedPlatformId: string | null;
  pendingCounts: Record<string, number>;
  copy: ChannelsCopy;
  onSelect(platformId: string): void;
}) {
  return (
    <ul className="space-y-1" aria-label={copy.title}>
      {platforms.map((platform) => {
        const selected = platform.id === selectedPlatformId;
        const pending = pendingCounts[platform.id] ?? 0;
        return (
          <li key={platform.id}>
            <button
              type="button"
              role="option"
              aria-selected={selected}
              data-channel-platform={platform.id}
              onClick={() => onSelect(platform.id)}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm ${
                selected
                  ? 'bg-control-active text-text-100'
                  : 'text-text-300 hover:bg-control-hover'
              }`}
            >
              <ChannelStatusDot platform={platform} />
              <ChannelPlatformIcon platform={platform} />
              <span className="min-w-0 flex-1 truncate">{platform.name}</span>
              {pending > 0 ? (
                <span
                  data-channel-pending-badge={platform.id}
                  className="shrink-0 rounded-full bg-danger/15 px-1.5 py-0.5 text-[10px] font-medium text-danger"
                >
                  {pending}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
