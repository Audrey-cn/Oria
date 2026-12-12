import { createContext, useContext } from 'react';
import { getBotAppearance } from '../model/botAppearance';
import type { BotLanguage } from '../model/types';
import type { BotMotionState, BotStreamMotionState } from '../model/botMotion';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import './BotOrb.css';

export type { BotMotionState } from '../model/botMotion';
export const BotGatewayStatusContext = createContext<string | undefined | null>(null);
export const BotOrbAppearanceContext = createContext<ReturnType<typeof getBotAppearance> | null>(
  null
);

export function botGatewayLabel(status: string | undefined, language: BotLanguage): string | null {
  if (status === undefined || status === 'ready') return null;
  return status === 'stopped' || status === 'crashed'
    ? language === 'zh'
      ? '离线'
      : 'Offline'
    : language === 'zh'
      ? '不可用'
      : 'Unavailable';
}

export function BotOrb({
  slug,
  active = false,
  listening = false,
  running = false,
  motionState = running ? 'thinking' : listening ? 'listening' : 'idle',
  size = 'list',
  frameless = false,
  interactive = false,
  animated = true,
  language,
  gatewayStatus,
}: {
  slug: string | null;
  active?: boolean;
  listening?: boolean;
  running?: boolean;
  motionState?: BotMotionState | BotStreamMotionState;
  size?: 'mini' | 'list' | 'header' | 'message' | 'hero';
  /** Kept for existing callers using the shared avatar surface. */
  showOriaPlanet?: boolean;
  /** Present the sculpture without the orb's decorative chrome and particle layers. */
  frameless?: boolean;
  interactive?: boolean;
  animated?: boolean;
  language: BotLanguage;
  /** Omitted status preserves compatibility for hosts without a gateway bridge. */
  gatewayStatus?: string;
}) {
  const inheritedGatewayStatus = useContext(BotGatewayStatusContext);
  const resolvedGatewayStatus = gatewayStatus ?? inheritedGatewayStatus ?? undefined;
  const previewAppearance = useContext(BotOrbAppearanceContext);
  const appearance = previewAppearance ?? getBotAppearance(slug);
  const { palette, persona, photoDataUrl } = appearance;
  const unavailableLabel = botGatewayLabel(resolvedGatewayStatus, language);
  const statusLabel =
    unavailableLabel ??
    {
      idle: undefined,
      listening: language === 'zh' ? '聆听中' : 'Listening',
      thinking: language === 'zh' ? '思考中' : 'Thinking',
      executing: language === 'zh' ? '执行工具' : 'Executing tools',
      'awaiting-approval': language === 'zh' ? '等待审批' : 'Awaiting approval',
      collaborating: language === 'zh' ? '协作中' : 'Collaborating',
      overnight: language === 'zh' ? '过夜托管中' : 'Running overnight',
      delivered: language === 'zh' ? '结果待签收' : 'Result ready',
      error: language === 'zh' ? '出错' : 'Error',
      previewing: language === 'zh' ? '预览中' : 'Previewing',
      inspecting: language === 'zh' ? '检视中' : 'Inspecting',
      searching: language === 'zh' ? '检索中' : 'Searching',
      handoff: language === 'zh' ? '任务交接中' : 'Handing off',
    }[motionState];
  return (
    <span
      className={`bot-orb bot-orb--${size}${frameless ? ' bot-orb--frameless' : ''}`}
      style={unavailableLabel ? { filter: 'grayscale(1)', opacity: 0.55 } : undefined}
      data-bot-orb={palette.name}
      data-bot-shape={photoDataUrl ? 'photo' : 'object'}
      data-active={active}
      data-listening={listening}
      data-running={running}
      data-motion-state={motionState}
      data-gateway-state={resolvedGatewayStatus}
      title={statusLabel}
    >
      {photoDataUrl ? (
        <img src={photoDataUrl} alt="" className="bot-orb-photo" decoding="sync" />
      ) : (
        <ObjectCompanion
          appearance={persona}
          state={unavailableLabel ? 'offline' : motionState}
          interactive={interactive || size === 'list' || size === 'mini' || size === 'header'}
          animated={animated && (size !== 'message' || motionState !== 'idle')}
        />
      )}
      {statusLabel && (
        <span
          role="status"
          aria-label={statusLabel}
          title={statusLabel}
          className="bot-orb-presence"
          style={
            unavailableLabel
              ? { background: 'var(--oria-text-muted-bot)', boxShadow: 'none' }
              : undefined
          }
        />
      )}
    </span>
  );
}
