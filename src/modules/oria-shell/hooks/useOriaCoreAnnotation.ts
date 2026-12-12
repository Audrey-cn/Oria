import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import type { BrowserAnnotationTarget, BrowserEvidenceItem } from '../../../widgets/detail-panel';
import { browserErrorMessage, evidenceText, makeId } from '../../../widgets/detail-panel';

// ── Types ────────────────────────────────────────────────

export interface BrowserAnnotation {
  id: string;
  x: number;
  y: number;
  percentX: number;
  percentY: number;
  text: string;
  createdAt: string;
  /** 被点中的真实页面元素（hitTest 异步补全；命中失败/无视图时缺省） */
  element?: { tagName: string; selector: string; text: string };
}

export interface UseOriaCoreAnnotationOptions {
  language: 'zh' | 'en';
  containerRef: RefObject<HTMLDivElement | null>;
  activeUrl: string;
  activeTitle: string;
  viewportLabel: string;
  onBrowserEvidence?(summary: string, attachmentPaths?: string[]): void;
  onError?(message: string): void;
  /** 容器坐标 → 被点击页面元素（main 进程 elementFromPoint 探测；无原生视图时可不传） */
  resolveElement?(
    x: number,
    y: number
  ): Promise<{
    tagName: string;
    selector: string;
    text: string;
  } | null>;
}

// ── Hook ─────────────────────────────────────────────────

export function useOriaCoreAnnotation({
  language,
  containerRef,
  activeUrl,
  activeTitle,
  viewportLabel,
  onBrowserEvidence,
  onError,
  resolveElement,
}: UseOriaCoreAnnotationOptions) {
  const [isCommentMode, setIsCommentMode] = useState(false);
  const [annotations, setAnnotations] = useState<BrowserAnnotation[]>([]);
  const [editingAnnotation, setEditingAnnotation] = useState<BrowserAnnotation | null>(null);
  const [editingText, setEditingText] = useState('');
  const draftRef = useRef<BrowserAnnotation | null>(null);

  useEffect(() => {
    // Coordinates and targets belong to the page that produced them.
    draftRef.current = null;
    setAnnotations([]);
    setEditingAnnotation(null);
    setEditingText('');
    return () => {
      draftRef.current = null;
    };
  }, [activeUrl]);

  const toggleCommentMode = useCallback(() => {
    setIsCommentMode((prev) => {
      if (prev) {
        // Leaving comment mode — discard any unsaved draft.
        setEditingAnnotation(null);
        setEditingText('');
        draftRef.current = null;
      }
      return !prev;
    });
  }, []);

  const handleContainerClick = useCallback(
    (e: MouseEvent) => {
      if (!isCommentMode) return;
      // Ignore clicks on the overlay's own interactive elements (markers, editor).
      const target = e.target as HTMLElement;
      if (target.closest('[data-annotation-ui]')) return;

      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);

      const draft: BrowserAnnotation = {
        id: makeId('annotation'),
        x: Math.round(x),
        y: Math.round(y),
        percentX: Math.round((x / w) * 10000) / 100,
        percentY: Math.round((y / h) * 10000) / 100,
        text: '',
        createdAt: new Date().toISOString(),
      };
      draftRef.current = draft;
      setEditingAnnotation(draft);
      setEditingText('');

      // 异步补全被点击的真实元素（Codex 对齐：注释携带点击元素；探测失败不影响
      // 编辑器即时出现，仅摘要缺 Target 字段）。迟到结果仅当仍在编辑同一草稿时采纳。
      if (!resolveElement) return;
      const reportFailure = (error: unknown) => {
        if (draftRef.current?.id !== draft.id) return;
        onError?.(
          browserErrorMessage(
            error,
            language === 'zh' ? '页面元素探测失败' : 'Page element hit test failed.'
          )
        );
      };
      try {
        void Promise.resolve(resolveElement(draft.x, draft.y))
          .then((element) => {
            if (!element || draftRef.current?.id !== draft.id) return;
            const enriched = { ...draft, element };
            draftRef.current = enriched;
            setEditingAnnotation(enriched);
          })
          .catch(reportFailure);
      } catch (error) {
        reportFailure(error);
      }
    },
    [isCommentMode, containerRef, resolveElement, onError, language]
  );

  const saveAnnotation = useCallback(() => {
    const draft = draftRef.current;
    if (!draft || !editingText.trim()) return;

    const saved: BrowserAnnotation = {
      ...draft,
      text: editingText.trim(),
    };
    setAnnotations((prev) => [...prev, saved]);

    // Build evidence item and send to chat. Target 携带被点击的真实元素
    // （evidenceText 会输出 Tag/Selector/Nearby text 行，chip 由此可溯源）。
    const target: BrowserAnnotationTarget = {
      x: saved.x,
      y: saved.y,
      percentX: saved.percentX,
      percentY: saved.percentY,
      tagName: saved.element?.tagName ?? 'annotation',
      ...(saved.element?.selector ? { selector: saved.element.selector } : {}),
      ...(saved.element?.text ? { text: saved.element.text } : {}),
    };
    const item: BrowserEvidenceItem = {
      id: saved.id,
      kind: 'annotation',
      title: activeTitle || activeUrl,
      url: activeUrl,
      note: saved.text,
      viewportLabel,
      createdAt: saved.createdAt,
      target,
      source: 'desktop-shell',
    };
    const summary = evidenceText(item, language);
    if (summary) {
      onBrowserEvidence?.(summary);
    }

    // Reset editor state.
    draftRef.current = null;
    setEditingAnnotation(null);
    setEditingText('');
  }, [editingText, activeTitle, activeUrl, viewportLabel, language, onBrowserEvidence]);

  const cancelEditing = useCallback(() => {
    draftRef.current = null;
    setEditingAnnotation(null);
    setEditingText('');
  }, []);

  const clearAnnotations = useCallback(() => {
    setAnnotations([]);
    draftRef.current = null;
    setEditingAnnotation(null);
    setEditingText('');
  }, []);

  return {
    isCommentMode,
    toggleCommentMode,
    annotations,
    editingAnnotation,
    editingText,
    setEditingText,
    handleContainerClick,
    saveAnnotation,
    cancelEditing,
    clearAnnotations,
    annotationCount: annotations.length,
  };
}
