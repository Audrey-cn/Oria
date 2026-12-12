// NC 特有功能（不参与镜像对账）：页面注释覆盖层 —— 点击页面钉注释反馈给 agent，
// Oria 自有域（composer 域仅有 imageComments 图像注释，无页面级注释概念）。
import { motion } from 'motion/react';
import { MessageSquarePlus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

// ── Copy ─────────────────────────────────────────────────

const copy = {
  zh: {
    helperText: '点击页面添加注释',
    saveHint: '⌘ Enter 保存',
    save: '发送',
    cancel: '取消',
    annotationPlaceholder: '例如：这个按钮点击后应打开运行进度，但现在没有反馈。',
  },
  en: {
    helperText: 'Click to add annotation',
    saveHint: '⌘ Enter to save',
    save: 'Send',
    cancel: 'Cancel',
    annotationPlaceholder:
      'Example: This button should open run progress, but there is no feedback.',
  },
} as const;

// ── Types ────────────────────────────────────────────────

export interface AnnotationOverlayProps {
  isCommentMode: boolean;
  annotations: Array<{
    id: string;
    percentX: number;
    percentY: number;
    text: string;
  }>;
  /** 当前编辑对象；可为未入列的新草稿（草稿不进 annotations，须单独渲染编辑器） */
  editingAnnotation: {
    id: string;
    percentX: number;
    percentY: number;
  } | null;
  editingText: string;
  onEditingTextChange(text: string): void;
  onSave(): void;
  onCancel(): void;
  language: 'zh' | 'en';
}

// ── Component ────────────────────────────────────────────

export function AnnotationOverlay({
  isCommentMode,
  annotations,
  editingAnnotation,
  editingText,
  onEditingTextChange,
  onSave,
  onCancel,
  language,
}: AnnotationOverlayProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-focus textarea when editing begins.
  useEffect(() => {
    if (editingAnnotation) {
      textareaRef.current?.focus();
    }
  }, [editingAnnotation]);

  // Cmd+Enter to save.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onSave();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    },
    [onSave, onCancel]
  );

  // 浮层编辑器：标记复编辑与背景新钉共用同一结构。原实现把编辑器嵌在
  // 既有标记的 map 分支里，新钉草稿不在列表中 → 编辑器永不可见
  // （2026-08-27 真机走查 + 行为测试发现）。
  const renderEditor = () => (
    <div
      className="absolute left-1/2 top-full z-30 mt-2 w-64 -translate-x-1/2 rounded-md border border-border-default bg-panel-elevated shadow-lg"
      data-annotation-ui
    >
      <textarea
        ref={textareaRef}
        value={editingText}
        onChange={(e) => onEditingTextChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t.annotationPlaceholder}
        className="h-20 w-full resize-none rounded-t-md border-b border-border-default bg-transparent px-3 py-2 text-[12px] leading-4 text-text-200 outline-none placeholder:text-text-500"
        autoFocus
      />
      <div className="flex items-center justify-between px-2 py-1.5">
        <span className="text-[10px] text-text-500">{t.saveHint}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCancel}
            className="flex h-6 items-center gap-1 rounded px-2 text-[11px] text-text-400 hover:bg-control-hover hover:text-text-200"
          >
            <X size={11} />
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={!editingText.trim()}
            className="flex h-6 items-center gap-1 rounded bg-accent px-2 text-[11px] text-accent-fg hover:bg-accent-hover disabled:opacity-40"
          >
            <MessageSquarePlus size={11} />
            {t.save}
          </button>
        </div>
      </div>
    </div>
  );

  if (!isCommentMode) return null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      className="pointer-events-auto absolute inset-0 z-20 cursor-crosshair"
    >
      {/* ── 新钉草稿（尚未入列 annotations）── */}
      {editingAnnotation && !annotations.some((a) => a.id === editingAnnotation.id) ? (
        <div
          key={editingAnnotation.id}
          className="absolute"
          style={{
            left: `${editingAnnotation.percentX}%`,
            top: `${editingAnnotation.percentY}%`,
            transform: 'translate(-50%, -50%)',
          }}
        >
          {renderEditor()}
        </div>
      ) : null}

      {/* ── Existing annotation markers ── */}
      {annotations.map((annotation, index) => {
        const isHovered = hoveredId === annotation.id;

        return (
          <div
            key={annotation.id}
            data-annotation-ui
            className="absolute"
            style={{
              left: `${annotation.percentX}%`,
              top: `${annotation.percentY}%`,
              transform: 'translate(-50%, -50%)',
            }}
          >
            {/* Marker circle */}
            <div
              className="relative flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[10px] font-medium text-accent-fg shadow-sm transition-transform hover:scale-110"
              onMouseEnter={() => setHoveredId(annotation.id)}
              onMouseLeave={() => setHoveredId(null)}
            >
              {index + 1}
            </div>

            {/* Tooltip on hover */}
            {isHovered && annotation.text ? (
              <div className="pointer-events-none absolute left-1/2 top-full z-30 mt-1 w-48 -translate-x-1/2 rounded border border-border-default bg-panel-elevated px-2 py-1.5 text-[11px] leading-4 text-text-200 shadow-lg">
                {annotation.text}
              </div>
            ) : null}
          </div>
        );
      })}

      {/* ── Helper text at bottom ── */}
      {!editingAnnotation ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <div className="rounded-full bg-panel-elevated/95 px-3 py-1 text-[11px] leading-4 text-text-400 shadow-sm backdrop-blur-sm">
            {t.helperText}
          </div>
        </div>
      ) : null}
    </motion.div>
  );
}
