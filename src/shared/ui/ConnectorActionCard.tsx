import './proposal-card.css';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Plug } from 'lucide-react';
import {
  CONNECTOR_STOREFRONT,
  type ConnectorStorefrontItem,
} from '../../../electron/shared/connector-storefront-catalog';
import { CAPABILITIES_CHANGED_EVENT, normalizeCapabilityId } from '../lib/capabilityLifecycle';
import { openConnectorInSettings } from '../lib/connectorNavigation';

export interface ConnectorActionDraft {
  connectorId: string;
  name?: string;
  action?: 'connect' | 'configure' | 'manage';
  reason?: string;
}

type LiveConnectorState = 'connected' | 'disabled' | 'needs_config' | 'available';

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
  profile = null,
}: {
  action: ConnectorActionDraft;
  language?: 'zh' | 'en';
  profile?: string | null;
}) {
  const zh = language === 'zh';
  const item = useMemo(() => findStorefrontItem(action.connectorId), [action.connectorId]);
  const resolvedId = item?.id ?? action.connectorId;
  const displayName = item?.name ?? action.name ?? action.connectorId;
  const [liveState, setLiveState] = useState<LiveConnectorState>(() =>
    item?.tier === 'bundled' && (item.id === 'oria-core' || item.id === 'ponytail')
      ? 'connected'
      : 'available'
  );

  useEffect(() => {
    let active = true;
    const checkLiveStatus = () => {
      const api = window.electronAPI?.oriaCore;
      if (!api?.getHubMcpCatalog) return;
      void api
        .getHubMcpCatalog({ profile: profile ?? null })
        .then((catalog) => {
          if (!active || !catalog) return;
          const targets = new Set<string>([normalizeCapabilityId(resolvedId)]);
          if (item?.mcpCatalogId) targets.add(normalizeCapabilityId(item.mcpCatalogId));
          const server = catalog.servers?.find((candidate) =>
            targets.has(normalizeCapabilityId(candidate.name))
          );
          const entry = catalog.entries?.find((candidate) =>
            targets.has(normalizeCapabilityId(candidate.name))
          );
          if (server) {
            if (server.enabled === false) {
              setLiveState('disabled');
            } else {
              setLiveState('connected');
            }
            return;
          }
          if (entry?.installed) {
            setLiveState('connected');
            return;
          }
          if (item?.tier === 'bundled' && (item.id === 'oria-core' || item.id === 'ponytail')) {
            setLiveState('connected');
            return;
          }
          setLiveState('available');
        })
        .catch(() => undefined);
    };

    checkLiveStatus();
    const onChanged = () => checkLiveStatus();
    const onInvalidate = (event: Event) => {
      const scopes = (event as CustomEvent<unknown>).detail;
      if (Array.isArray(scopes) && (scopes.includes('mcp') || scopes.includes('config'))) {
        checkLiveStatus();
      }
    };
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, onChanged);
    window.addEventListener('oria-core:invalidate', onInvalidate);
    return () => {
      active = false;
      window.removeEventListener(CAPABILITIES_CHANGED_EVENT, onChanged);
      window.removeEventListener('oria-core:invalidate', onInvalidate);
    };
  }, [item?.id, item?.mcpCatalogId, item?.tier, profile, resolvedId]);

  const handleOpen = () => {
    openConnectorInSettings(resolvedId);
  };

  if (liveState === 'connected') {
    return (
      <section
        className="ncc-proposal-receipt"
        data-interactive-card="connector-action"
        data-connector-id={resolvedId}
        data-connector-status="connected"
        data-confirmed="true"
      >
        <span aria-hidden="true">✓</span>
        <span>{zh ? '已连接能力' : 'Connected'}</span>
        <span aria-hidden="true">·</span>
        <span className="ncc-receipt-name" title={displayName}>
          {displayName}
        </span>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={handleOpen}>
          {zh ? '管理设置' : 'Manage'} <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </section>
    );
  }

  const statusLabel =
    liveState === 'disabled'
      ? zh
        ? '已停用'
        : 'Disabled'
      : liveState === 'needs_config'
        ? zh
          ? '待配置'
          : 'Needs setup'
        : zh
          ? '未连接'
          : 'Not connected';

  const subtitle =
    action.reason ||
    (item ? (zh ? item.zhDescription : item.enDescription) : '') ||
    (zh ? '在扩展中心完成连接器配置与授权' : 'Configure and connect in Extension Center');

  const ctaLabel =
    liveState === 'disabled' ? (zh ? '前往启用' : 'Enable') : zh ? '前往配置' : 'Configure';

  return (
    <section
      className="ncc-proposal-card"
      data-interactive-card="connector-action"
      data-connector-id={resolvedId}
      data-connector-status={liveState}
      onClick={handleOpen}
    >
      <div className="ncc-proposal-preview-trigger">
        <span className="ncc-card-icon-badge" aria-hidden="true">
          <Plug size={15} strokeWidth={1.75} />
        </span>
        <span className="ncc-proposal-description">
          <span className="ncc-proposal-title">
            {displayName}
            <span className="ncc-proposal-skipped-label" style={{ marginInlineStart: 8 }}>
              {statusLabel}
            </span>
          </span>
          <span className="ncc-proposal-summary">{subtitle}</span>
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
    </section>
  );
}
