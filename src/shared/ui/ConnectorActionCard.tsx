import './proposal-card.css';
import { useContext, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Check, Globe, Plug } from 'lucide-react';
import { ConnectorBrowserContext } from '../lib/connectorBrowser';
import {
  connectorInstallState,
  websiteForConnector,
  connectorRoute,
  connectorVerificationHint,
  type ConnectorRoute,
} from '../../../electron/shared/connector-discovery';
import { setupKind, setupLabels, type SetupKind } from '../../../electron/shared/connector-setup';
import {
  CONNECTOR_STOREFRONT,
  type ConnectorStorefrontItem,
} from '../../../electron/shared/connector-storefront-catalog';
import { CAPABILITIES_CHANGED_EVENT, normalizeCapabilityId } from '../lib/capabilityLifecycle';
import { openConnectorInSettings } from '../lib/connectorNavigation';
import { ActivityProfileContext } from './OriaThinkingMascot';

export interface ConnectorActionDraft {
  connectorId: string;
  name?: string;
  action?: 'connect' | 'configure' | 'manage';
  reason?: string;
}

interface LiveConnectorState {
  id: string;
  profile: string | null;
  status: ReturnType<typeof connectorInstallState> | 'unknown';
  route: ConnectorRoute;
  setup?: SetupKind;
  website?: string;
}

const ALLOWED_KEYS = new Set(['connectorId', 'connector_id', 'id', 'name', 'action', 'reason']);
const VALID_ACTIONS = new Set(['connect', 'configure', 'manage']);

export function parseConnectorActionJson(raw: string): ConnectorActionDraft | null {
  try {
    const parsed: unknown = JSON.parse(raw.trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).some((key) => !ALLOWED_KEYS.has(key))) return null;
    const rawId = record.connectorId ?? record.connector_id ?? record.id;
    if (typeof rawId !== 'string' || !rawId.trim()) return null;
    const connectorId = rawId.trim().slice(0, 80);
    const name =
      typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined;
    const reason =
      typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : undefined;
    const actionRaw =
      typeof record.action === 'string' ? record.action.trim().toLowerCase() : undefined;
    const action =
      actionRaw && VALID_ACTIONS.has(actionRaw)
        ? (actionRaw as ConnectorActionDraft['action'])
        : 'connect';
    return { connectorId, ...(name ? { name } : {}), action, ...(reason ? { reason } : {}) };
  } catch {
    return null;
  }
}

export function isClosedConnectorActionFence(source: string): boolean {
  const lines = source.trimEnd().split(/\r?\n/);
  if (lines.length < 3) return false;
  const open = /^ {0,3}(`{3,}|~{3,})oria-connector-action[ \t]*$/.exec(lines[0] ?? '');
  if (!open) return false;
  const fenceChar = open[1]![0]!;
  const close = new RegExp(`^ {0,3}${fenceChar}{${open[1]!.length},}[ \\t]*$`);
  return close.test(lines.at(-1) ?? '');
}

function findStorefrontItem(connectorId: string): ConnectorStorefrontItem | undefined {
  const target = normalizeCapabilityId(connectorId);
  return CONNECTOR_STOREFRONT.find(
    (item) =>
      normalizeCapabilityId(item.id) === target ||
      (item.mcpCatalogId ? normalizeCapabilityId(item.mcpCatalogId) === target : false)
  );
}

export function ConnectorActionCard({
  action,
  language = 'zh',
  profile: explicitProfile,
}: {
  action: ConnectorActionDraft;
  language?: 'zh' | 'en';
  profile?: string | null;
}) {
  const zh = language === 'zh';
  const { open } = useContext(ConnectorBrowserContext);
  const conversationProfile = useContext(ActivityProfileContext);
  const profile = explicitProfile === undefined ? conversationProfile : explicitProfile;
  const item = useMemo(() => findStorefrontItem(action.connectorId), [action.connectorId]);
  const resolvedId = item?.id ?? action.connectorId;
  const displayName = item?.name ?? action.name ?? action.connectorId;
  const bundled = item?.tier === 'bundled' && (item.id === 'oria-core' || item.id === 'ponytail');
  const [result, setResult] = useState<LiveConnectorState>();
  const current = result?.id === resolvedId && result.profile === profile ? result : undefined;
  const status = current?.status ?? 'unknown';

  useEffect(() => {
    const api = window.electronAPI?.oriaCore;
    if (bundled || !api?.getHubMcpCatalog) return;
    let revision = 0;
    const targets = new Set([normalizeCapabilityId(resolvedId)]);
    if (item?.mcpCatalogId) targets.add(normalizeCapabilityId(item.mcpCatalogId));
    const matches = ({ name }: { name: string }) => targets.has(normalizeCapabilityId(name));
    const checkLiveStatus = () => {
      const request = ++revision;
      void api
        .getHubMcpCatalog({ profile })
        .then((catalog) => {
          if (revision !== request) return;
          // The storefront merges aliases in catalog order. A legacy server
          // and a new installation can both match the same storefront ID.
          const server = catalog.servers.filter(matches).at(-1);
          const entry = catalog.entries.filter(matches).at(-1);
          const status = connectorInstallState(server, entry);
          setResult({
            id: resolvedId,
            profile,
            status,
            route: connectorRoute(server, entry, item?.template),
            website: websiteForConnector(resolvedId, entry, item?.template, server),
            setup:
              status === 'available' && (entry || item?.template)
                ? setupKind(item ?? { id: resolvedId }, entry)
                : undefined,
          });
        })
        .catch(() => {
          if (revision === request) setResult(undefined);
        });
    };

    checkLiveStatus();
    const onChanged = () => checkLiveStatus();
    const onInvalidate = (event: Event) => {
      const scopes = (event as CustomEvent<unknown>).detail;
      // Generic runtime 'config' notifications also accompany every session
      // update. Only a direct config invalidation warrants an extra refresh.
      if (
        Array.isArray(scopes) &&
        (scopes.includes('mcp') ||
          (event.type === 'oria-core:invalidate' && scopes.includes('config')))
      ) {
        checkLiveStatus();
      }
    };
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, onChanged);
    window.addEventListener('oria-core:invalidate', onInvalidate);
    window.addEventListener('oria-core:invalidated', onInvalidate);
    return () => {
      revision++;
      window.removeEventListener(CAPABILITIES_CHANGED_EVENT, onChanged);
      window.removeEventListener('oria-core:invalidate', onInvalidate);
      window.removeEventListener('oria-core:invalidated', onInvalidate);
    };
  }, [bundled, item, profile, resolvedId]);

  const handleOpen = () => {
    openConnectorInSettings(resolvedId, profile);
  };

  if (bundled) {
    return (
      <section
        className="ncc-proposal-receipt"
        data-interactive-card="connector-action"
        data-connector-id={resolvedId}
        data-connector-status="connected"
        data-confirmed="true"
      >
        <Check size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{zh ? '内置能力' : 'Built-in'}</span>
        <span aria-hidden="true">·</span>
        <span className="ncc-receipt-name" title={displayName}>
          {displayName}
        </span>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={handleOpen}>
          {zh ? '管理设置' : 'Manage'}{' '}
          <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </section>
    );
  }

  const oauth = current?.route === 'oauth';
  const [statusLabel, ctaLabel] = {
    unknown: [zh ? '状态待确认' : 'Status unavailable', zh ? '前往配置' : 'Configure'],
    available: [zh ? '未连接' : 'Not connected', zh ? '前往配置' : 'Configure'],
    disabled: [zh ? '已停用' : 'Disabled', zh ? '前往启用' : 'Enable'],
    unverified: oauth
      ? [
          zh ? '已安装 · 授权待确认' : 'Installed · Check authorization',
          zh ? '查看授权' : 'Review access',
        ]
      : [zh ? '已安装 · 待验证' : 'Installed · Unverified', zh ? '前往验证' : 'Verify'],
  }[status];
  const description =
    action.reason ||
    (item ? (zh ? item.zhDescription : item.enDescription) : '') ||
    (zh ? '在扩展中心查看连接设置。' : 'Review settings in Extension Center.');
  const subtitle =
    current?.status === 'unverified'
      ? connectorVerificationHint(current.route, item?.template)[language]
      : current?.setup
        ? `${setupLabels[current.setup][zh ? 0 : 1]} · ${description}`
        : description;

  return (
    <section
      className="ncc-proposal-card"
      data-interactive-card="connector-action"
      data-connector-id={resolvedId}
      data-connector-status={status}
      onClick={handleOpen}
    >
      <div className="ncc-proposal-preview-trigger">
        <span className="ncc-card-icon-badge" aria-hidden="true">
          <Plug size={14} strokeWidth={1.75} />
        </span>
        <span className="ncc-proposal-description">
          <span className="ncc-proposal-title">
            {displayName}{' '}
            <span className="ncc-proposal-skipped-label" role="status">
              {statusLabel}
            </span>
          </span>
          <span className="ncc-proposal-summary" title={subtitle}>
            {subtitle}
          </span>
        </span>
      </div>
      <button
        type="button"
        className="ncc-proposal-primary"
        onClick={(event) => {
          event.stopPropagation();
          handleOpen();
        }}
      >
        {ctaLabel}
      </button>
      {open && current?.website && (
        <WebsiteAction
          key={JSON.stringify([profile, resolvedId])}
          host={new URL(current.website).hostname}
          open={() => open(resolvedId)}
          zh={zh}
        />
      )}
    </section>
  );
}

function WebsiteAction({
  host,
  open,
  zh,
}: {
  host: string;
  open: () => Promise<void>;
  zh: boolean;
}) {
  const [state, setState] = useState<'idle' | 'opening' | 'failed'>('idle');
  return (
    <div className="ncc-connector-website">
      <button
        type="button"
        disabled={state === 'opening'}
        title={
          zh
            ? '共用内置浏览器登录态。打开网页不会授权连接器。'
            : 'Uses the shared browser sign-in. Opening a page grants no connector access.'
        }
        onClick={async (event) => {
          event.stopPropagation();
          setState('opening');
          try {
            await open();
            setState('idle');
          } catch {
            setState('failed');
          }
        }}
      >
        <Globe size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>
          {zh ? '在内置浏览器打开' : 'Open in built-in browser'} · {host}
        </span>
      </button>
      {state === 'failed' && (
        <span role="status">
          {zh
            ? '网页未打开，可在连接设置中重试。'
            : 'Page unavailable. Try again in connection settings.'}
        </span>
      )}
    </div>
  );
}
