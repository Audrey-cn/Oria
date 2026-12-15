import { useEffect, useMemo, useState } from 'react';
import {
  CONNECTOR_DISPLAY_NAMES,
  detectReferencedConnectors,
  missingConnectorIds,
  type BotCapabilityConnector,
} from '../../../shared/lib/botCapabilityManifest';
import { openConnectorInSettings } from '../../../shared/lib/connectorNavigation';
import { readBotConnectors } from '../model/botCapabilityLoader';
import type { BotLanguage } from '../model/types';

/** Connectors the target lacks for work that obviously needs them; empty while unknown. */
export function useMissingConnectors(
  texts: readonly string[],
  hints: readonly string[] | undefined,
  targetKey: string | null,
  load: (() => Promise<readonly BotCapabilityConnector[] | undefined>) | undefined
): string[] {
  const required = useMemo(
    () => [...new Set([...(hints ?? []), ...detectReferencedConnectors(texts)])],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hints, texts.join('\u0000')]
  );
  const [state, setState] = useState<{
    key: string;
    connectors: readonly BotCapabilityConnector[] | undefined;
  } | null>(null);
  useEffect(() => {
    if (!load || !targetKey || required.length === 0) return;
    let cancelled = false;
    void load()
      .catch(() => undefined)
      .then((connectors) => {
        if (!cancelled) setState({ key: targetKey, connectors });
      });
    return () => {
      cancelled = true;
    };
    // `load` is rebuilt per render; the target key and the requirement count are its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, required.length]);
  return state?.key === targetKey ? missingConnectorIds(required, state.connectors) : [];
}

export function BotConnectorGapNotice({
  language,
  targetName,
  targetProfile,
  missing,
  disabled,
  onSendAnyway,
}: {
  language: BotLanguage;
  targetName: string;
  targetProfile: string | null;
  missing: readonly string[];
  disabled?: boolean;
  onSendAnyway: () => void;
}) {
  if (missing.length === 0) return null;
  const zh = language === 'zh';
  const names = missing.map((id) => CONNECTOR_DISPLAY_NAMES[id] ?? id);
  return (
    <p
      role="status"
      className="bot-forward-status bot-forward-status--warn"
      data-bot-forward-connector-notice
    >
      <span>
        {zh
          ? `目标伙伴未连接 ${names.join('、')}`
          : `${targetName} isn’t connected to ${names.join(', ')}`}
      </span>
      <button
        type="button"
        className="bot-forward-inline-link"
        disabled={disabled}
        onClick={() => openConnectorInSettings(missing[0], targetProfile)}
      >
        {zh ? '去连接' : 'Connect'}
      </button>
      <button
        type="button"
        className="bot-forward-inline-link"
        disabled={disabled}
        onClick={onSendAnyway}
      >
        {zh ? '仍然发送' : 'Send anyway'}
      </button>
    </p>
  );
}
