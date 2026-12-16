import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';

import type { ChannelsCopy } from './copy';
import { channelQrSetup, type OriaCoreMessagingPlatform } from '../model/types';
import { ChannelPlatformIcon, ChannelStatusDot } from './ChannelPlatformList';

const spotlightPlatformIds = ['feishu', 'telegram', 'slack', 'discord', 'whatsapp'];

// Keep existing channels accessible, then use the actual remaining fields.
// A fieldless platform can still require an external bridge or a pairing step.
function setupRank(platform: OriaCoreMessagingPlatform, canScan: boolean) {
  if (platform.configured || platform.enabled) return 0;
  if (canScan) return 1;
  if (platform.id === 'whatsapp') return 3;
  const missing = platform.fields.filter((field) => field.required && !field.isSet);
  if (
    missing.some(({ key }) =>
      /(?:^|_)(?:(?:app|client|corp|project)_(?:id|secret)|service_account_json)$/i.test(key)
    )
  )
    return 4;
  if (missing.length && missing.every(({ key }) => /(?:^|_)(?:token|api_key)$/i.test(key)))
    return 2;
  return missing.length ? 3 : 2;
}

export function ChannelPlatformPicker({
  platforms,
  selectedPlatformId,
  pendingCounts,
  qrEnabled = false,
  copy,
  onSelect,
}: {
  platforms: OriaCoreMessagingPlatform[];
  selectedPlatformId: string | null;
  pendingCounts: Record<string, number>;
  qrEnabled?: boolean;
  copy: ChannelsCopy;
  onSelect(platformId: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [advancedOverride, setAdvancedOverride] = useState<boolean | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const advancedId = useId();

  const selected = platforms.find((platform) => platform.id === selectedPlatformId) ?? null;
  const selectedPending = selected ? (pendingCounts[selected.id] ?? 0) : 0;
  const normalizedQuery = query.trim().toLowerCase();
  const wechatId = platforms.some(({ id }) => id === 'weixin') ? 'weixin' : 'wechat';
  // Surface available scan flows before asking users to open advanced channels.
  // Older runtimes without a capability flag keep their original grouping.
  const spotlightIds = [
    wechatId,
    ...spotlightPlatformIds,
    ...platforms
      .filter(
        (p) =>
          ['dingtalk', 'wecom', 'qqbot'].includes(p.id) && (canScan(p) || p.configured || p.enabled)
      )
      .map((p) => p.id),
  ];
  function canScan(platform: OriaCoreMessagingPlatform) {
    const setup = channelQrSetup(platform);
    return qrEnabled && setup !== null && setup !== 'bridge_missing';
  }
  function compareSetup(a: OriaCoreMessagingPlatform, b: OriaCoreMessagingPlatform) {
    return setupRank(a, canScan(a)) - setupRank(b, canScan(b));
  }
  const filtered = platforms.filter(
    ({ id, name }) =>
      name.toLowerCase().includes(normalizedQuery) || id.toLowerCase().includes(normalizedQuery)
  );
  const spotlight = spotlightIds
    .flatMap((id) => filtered.find((platform) => platform.id === id) ?? [])
    .sort(compareSetup);
  const advanced = filtered.filter(({ id }) => !spotlightIds.includes(id)).sort(compareSetup);
  const advancedExpanded = advancedOverride ?? (normalizedQuery !== '' && advanced.length > 0);

  useEffect(() => {
    if (!open) return;
    // 非 DOM 测试环境没有布局 API。
    if (typeof document === 'undefined') return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    setQuery('');
    setAdvancedOverride(null);
  }, [open]);

  function closePicker() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function renderPlatform(platform: OriaCoreMessagingPlatform) {
    const isSelected = platform.id === selectedPlatformId;
    const pending = pendingCounts[platform.id] ?? 0;
    return (
      <li key={platform.id} role="presentation">
        <button
          type="button"
          role="option"
          aria-selected={isSelected}
          aria-description={canScan(platform) ? copy.qrSetup : undefined}
          data-channel-platform={platform.id}
          onClick={() => {
            onSelect(platform.id);
            closePicker();
          }}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
            isSelected ? 'bg-control-active text-text-100' : 'text-text-300 hover:bg-control-hover'
          }`}
        >
          <ChannelStatusDot platform={platform} />
          <ChannelPlatformIcon platform={platform} />
          <span className="min-w-0 flex-1 truncate">{platform.name}</span>
          {canScan(platform) && (
            <span aria-hidden className="shrink-0 text-[11px] text-text-400">
              {copy.qrSetup}
            </span>
          )}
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
  }

  return (
    <div
      ref={rootRef}
      className="relative w-full max-w-xs"
      data-channel-picker
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          closePicker();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        data-channel-platform={selected?.id ?? undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-channel-picker-trigger
        onClick={() => setOpen((value) => !value)}
        className="flex h-9 w-full items-center gap-2 rounded-md border border-border bg-control px-2.5 text-sm text-text-100 outline-none transition-colors hover:border-border-hover focus-visible:outline-2 focus-visible:outline-offset-1"
      >
        {selected ? (
          <>
            <ChannelStatusDot platform={selected} />
            <ChannelPlatformIcon platform={selected} />
          </>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-left">
          {selected?.name ?? copy.stateLabel}
        </span>
        {selectedPending > 0 && selected ? (
          <span
            data-channel-pending-badge={selected.id}
            className="shrink-0 rounded-full bg-danger/15 px-1.5 py-0.5 text-[10px] font-medium text-danger"
          >
            {selectedPending}
          </span>
        ) : null}
        <ChevronDown
          aria-hidden="true"
          size={14}
          className={`shrink-0 text-text-500 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={copy.title}
          className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-border-subtle bg-panel shadow-summary-panel"
        >
          <div className="flex h-8 items-center gap-1.5 border-b border-border-subtle px-2">
            <Search aria-hidden="true" size={13} className="shrink-0 text-text-500" />
            <input
              type="text"
              role="searchbox"
              aria-label={copy.searchPlaceholder}
              data-channel-picker-search
              autoFocus
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setAdvancedOverride(null);
              }}
              placeholder={copy.searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-xs text-text-100 outline-none placeholder:text-text-500"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {spotlight.length > 0 ? (
              <ul role="listbox" aria-label={copy.title}>
                {spotlight.map(renderPlatform)}
              </ul>
            ) : null}
            {advanced.length > 0 ? (
              <>
                <button
                  type="button"
                  aria-controls={advancedId}
                  aria-expanded={advancedExpanded}
                  onClick={() => setAdvancedOverride(!advancedExpanded)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover"
                >
                  {copy.advancedChannels}
                  <ChevronDown
                    aria-hidden="true"
                    size={14}
                    className={`shrink-0 transition-transform motion-reduce:transition-none ${advancedExpanded ? 'rotate-180' : ''}`}
                  />
                </button>
                <div
                  id={advancedId}
                  aria-hidden={!advancedExpanded}
                  inert={!advancedExpanded}
                  className={`grid transition-[grid-template-rows,visibility] duration-200 motion-reduce:transition-none ${advancedExpanded ? 'visible grid-rows-[1fr]' : 'invisible grid-rows-[0fr]'}`}
                >
                  <ul role="listbox" aria-label={copy.advancedChannels} className="overflow-hidden">
                    {advanced.map(renderPlatform)}
                  </ul>
                </div>
              </>
            ) : null}
            {filtered.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-text-500">{copy.searchEmpty}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
