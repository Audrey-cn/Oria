import { X } from 'lucide-react';
import type { CSSProperties } from 'react';

interface WorkspacePiPStatusPillProps {
  active: boolean;
  source: 'browser' | 'cua-desktop';
  targetLabel: string;
  onToggleExpanded?: () => void;
  onEmergencyStop?: () => void;
  language?: 'zh' | 'en';
}

export function WorkspacePiPStatusPill({
  active,
  source,
  targetLabel,
  onToggleExpanded,
  onEmergencyStop,
  language = 'en',
}: WorkspacePiPStatusPillProps) {
  const isZh = language === 'zh';
  const isCUA = source === 'cua-desktop';

  if (!active) return null;

  return (
    <div
      className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/8 px-3 py-1.5 text-xs font-medium text-accent backdrop-blur-sm"
      style={
        {
          '--status-pill-animate': 'pulse',
        } as CSSProperties
      }
    >
      {/* Pulsing indicator dot */}
      <span className="relative flex h-1.5 w-1.5">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75 motion-reduce:animate-none" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-accent" />
      </span>

      {/* Source icon */}
      <span aria-hidden="true">{isCUA ? '🖥' : '🌐'}</span>

      {/* Status text */}
      {onToggleExpanded ? (
        <button type="button" onClick={onToggleExpanded} className="truncate max-w-xs">
          {isZh ? 'AI 控制中' : 'AI controlling'} · {targetLabel}
        </button>
      ) : (
        <span className="truncate max-w-xs">
          {isZh ? 'AI 控制中' : 'AI controlling'} · {targetLabel}
        </span>
      )}

      {/* Emergency stop button */}
      {onEmergencyStop && (
        <button
          type="button"
          onClick={onEmergencyStop}
          className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-red-400/20"
          title={isZh ? '急停 (Esc 或 ⌘.)' : 'Emergency stop (Esc or ⌘.)'}
        >
          <X className="h-3 w-3 text-red-500" />
        </button>
      )}
    </div>
  );
}
