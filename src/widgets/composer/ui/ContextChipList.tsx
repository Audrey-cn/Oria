import { Camera, FileText, MousePointer2, X } from 'lucide-react';

export interface ComposerContextChip {
  id: string;
  kind: 'screenshot' | 'element' | 'annotation' | 'assets' | 'context';
  label: string;
  title: string;
  subtitle?: string;
  thumbnailUrl?: string;
  detail?: string;
  note?: string;
  canEditNote?: boolean;
  canRemove?: boolean;
  contributesToSubmission?: boolean;
}

const contextIcon = (kind: ComposerContextChip['kind']) => {
  if (kind === 'screenshot') return Camera;
  if (kind === 'annotation' || kind === 'element') return MousePointer2;
  return FileText;
};

interface ContextChipListProps {
  contextChips: ComposerContextChip[];
  prefetchedPaths?: ReadonlySet<string>;
  language?: string;
  activeContextChipId: string | null;
  onToggleChip: (chipId: string) => void;
  onRemoveChip?: (chipId: string) => void;
  onUpdateChipNote?: (chipId: string, note: string) => void;
  onCloseDetail: () => void;
  removeLabel: string;
  detailLabel: string;
  noteLabel: string;
}

export function ContextChipList({
  contextChips,
  prefetchedPaths,
  language,
  activeContextChipId,
  onToggleChip,
  onRemoveChip,
  onUpdateChipNote,
  onCloseDetail,
  removeLabel,
  detailLabel,
  noteLabel,
}: ContextChipListProps) {
  if (contextChips.length === 0) return null;

  const activeContextChip = activeContextChipId
    ? contextChips.find((chip) => chip.id === activeContextChipId)
    : undefined;

  return (
    <div className="flex flex-wrap gap-1.5 border-b border-border-subtle px-3 py-2">
      {contextChips.map((chip) => {
        const ContextIcon = contextIcon(chip.kind);
        const selected = chip.id === activeContextChipId;
        return (
          <span
            key={chip.id}
            data-composer-context-chip
            className={`inline-flex max-w-[260px] items-center gap-1.5 px-2 py-1 text-xs transition-colors ${
              chip.thumbnailUrl ? 'rounded-lg border border-border-subtle' : 'rounded-md'
            } ${
              selected
                ? 'bg-accent/[0.07] text-text-100'
                : 'bg-accent/[0.035] text-text-300 hover:bg-accent/[0.06]'
            }`}
            title={chip.subtitle || chip.title}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              onClick={() => onToggleChip(chip.id)}
              aria-expanded={selected}
            >
              {chip.thumbnailUrl ? (
                <img
                  src={chip.thumbnailUrl}
                  alt={chip.label}
                  className="h-10 w-14 shrink-0 rounded object-cover"
                />
              ) : (
                <>
                  <ContextIcon size={14} className="shrink-0 text-accent-brand" />
                  {chip.kind !== 'element' && (
                    <span className="shrink-0 font-medium text-accent-brand">{chip.label}</span>
                  )}
                </>
              )}
              <span className="min-w-0 truncate text-text-300">{chip.title}</span>
              {prefetchedPaths?.has(chip.title) && (
                <span
                  data-testid="composer-prefetch-chip"
                  title={
                    language === 'zh' ? '已预取 · LRU 命中' : 'Speculatively prefetched · LRU warm'
                  }
                >
                  ⚡
                </span>
              )}
            </button>
            {onRemoveChip && chip.canRemove !== false && (
              <button
                type="button"
                onClick={() => onRemoveChip(chip.id)}
                className="ml-0.5 rounded p-0.5 text-text-500 hover:bg-control-hover hover:text-text-200"
                aria-label={removeLabel}
                title={removeLabel}
              >
                <X size={12} />
              </button>
            )}
          </span>
        );
      })}
      {activeContextChip && (
        <ContextChipDetail
          chip={activeContextChip}
          onClose={onCloseDetail}
          onUpdateNote={onUpdateChipNote}
          detailLabel={detailLabel}
          noteLabel={noteLabel}
          removeLabel={removeLabel}
        />
      )}
    </div>
  );
}

function ContextChipDetail({
  chip,
  onClose,
  onUpdateNote,
  detailLabel,
  noteLabel,
}: {
  chip: ComposerContextChip;
  onClose: () => void;
  onUpdateNote?: (chipId: string, note: string) => void;
  detailLabel: string;
  noteLabel: string;
  removeLabel: string;
}) {
  return (
    <div
      data-composer-context-detail
      className="basis-full rounded-lg surface-panel-muted px-3 py-2 text-xs shadow-control"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 font-medium text-text-200">{detailLabel}</div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-200"
          aria-label={detailLabel}
        >
          <X size={12} />
        </button>
      </div>
      {chip.detail && (
        <div className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-md bg-control/50 px-2 py-1.5 font-mono text-[10px] leading-4 text-text-500">
          {chip.detail}
        </div>
      )}
      {chip.canEditNote && (
        <label className="mt-2 block">
          <span className="mb-1 block text-[10px] font-medium uppercase tracking-normal text-text-500">
            {noteLabel}
          </span>
          <textarea
            value={chip.note ?? ''}
            onChange={(event) => onUpdateNote?.(chip.id, event.target.value)}
            className="min-h-[52px] w-full resize-none rounded-md bg-control px-2 py-1.5 text-xs leading-5 text-text-100 outline-none placeholder:text-text-500 focus:bg-control-hover"
          />
        </label>
      )}
    </div>
  );
}
