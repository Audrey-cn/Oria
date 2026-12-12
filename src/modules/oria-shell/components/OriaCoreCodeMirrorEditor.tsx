import { useLayoutEffect, useRef, useState } from 'react';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { streamLanguageForFile } from '../../../widgets/detail-panel';

interface Props {
  value: string;
  language: string;
  filePath?: string;
  wordWrap?: boolean;
  goToLineRequest?: { line: number; token: number } | null;
  label: string;
  gutterWidth: string;
  initialScroll: { top: number; left: number };
  onChange(value: string): void;
  onScroll(top: number, left: number): void;
  onView(view: EditorView | null): void;
  onSelectLines(start: number, end: number): void;
}

function languageExtension(name: string, filePath?: string): Extension {
  switch (name.toLowerCase()) {
    case 'ts':
    case 'typescript':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'js':
    case 'javascript':
    case 'mjs':
    case 'cjs':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'py':
    case 'python':
      return python();
    case 'md':
    case 'mdx':
    case 'mdown':
    case 'markdown':
      return markdown();
    case 'htm':
    case 'html':
    case 'svg':
      return html();
    case 'css':
      return css();
    case 'json':
    case 'jsonc':
      return json();
    default:
      return (
        (filePath ? streamLanguageForFile(filePath) : undefined) ??
        streamLanguageForFile(name) ??
        []
      );
  }
}

/** One view per file mount; external content updates preserve selection and history. */
export function OriaCoreCodeMirrorEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [wrapping] = useState(() => new Compartment());
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => {
    if (!host.current) return;
    let anchorLine = 1;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          languageExtension(latest.current.language, latest.current.filePath),
          wrapping.of(latest.current.wordWrap ? EditorView.lineWrapping : []),
          history(),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(
            HighlightStyle.define([
              { tag: tags.comment, color: 'var(--oria-text-muted)', fontStyle: 'italic' },
              { tag: [tags.keyword, tags.tagName], color: 'var(--oria-accent-teal)' },
              { tag: [tags.string, tags.inserted], color: 'var(--oria-accent-emerald)' },
              { tag: [tags.number, tags.bool, tags.null], color: 'var(--oria-status-warning)' },
              {
                tag: [
                  tags.function(tags.variableName),
                  tags.typeName,
                  tags.heading,
                  tags.propertyName,
                ],
                color: 'var(--oria-accent-cyan)',
              },
              { tag: [tags.invalid, tags.deleted], color: 'var(--oria-text-error-bot)' },
            ])
          ),
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
          lineNumbers({
            domEventHandlers: {
              mousedown: (editor, line, event) => {
                const pointer = event as MouseEvent;
                if (pointer.button !== 0) return false;
                event.preventDefault();
                const number = editor.state.doc.lineAt(line.from).number;
                if (!pointer.shiftKey) anchorLine = number;
                const start = Math.min(anchorLine, number);
                const end = Math.max(anchorLine, number);
                editor.dispatch({
                  selection: EditorSelection.range(
                    editor.state.doc.line(start).from,
                    editor.state.doc.line(end).to + (end < editor.state.doc.lines ? 1 : 0)
                  ),
                });
                latest.current.onSelectLines(start, end);
                editor.focus();
                return true;
              },
            },
          }),
          highlightActiveLineGutter(),
          EditorView.contentAttributes.of({
            'aria-label': latest.current.label,
            spellcheck: 'false',
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            scroll: (_event, editor) => {
              latest.current.onScroll(editor.scrollDOM.scrollTop, editor.scrollDOM.scrollLeft);
            },
          }),
          EditorView.theme({
            '&': {
              height: '100%',
              backgroundColor: 'var(--oria-surface-canvas)',
              color: 'var(--oria-text-primary)',
              fontSize: 'var(--oria-editor-font-size, 12px)',
            },
            '&.cm-focused': { outline: 'none' },
            '.cm-scroller': {
              fontFamily: 'var(--font-mono)',
              lineHeight: '22px',
              overflow: 'auto',
            },
            '.cm-content': {
              padding: '12px 0',
              fontSize: 'var(--oria-editor-font-size, 12px)',
              lineHeight: '22px',
              fontVariantLigatures: 'none',
              caretColor: 'var(--oria-text-primary)',
            },
            '.cm-line': { padding: '0 12px', borderLeft: '2px solid transparent' },
            '.cm-gutters': {
              backgroundColor: 'var(--oria-surface-canvas)',
              color: 'var(--oria-text-muted)',
              borderRight: '1px solid var(--oria-border-subtle)',
            },
            '.cm-lineNumbers': {
              minWidth: `calc(${latest.current.gutterWidth} - 1px)`,
              boxSizing: 'border-box',
              fontSize: 'calc(var(--oria-editor-font-size, 12px) - 1px)',
            },
            '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 0', cursor: 'pointer' },
            '.cm-activeLineGutter': {
              color: 'var(--oria-accent-teal)',
              backgroundColor: 'var(--oria-surface-card-hover)',
            },
            '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection':
              { backgroundColor: 'var(--oria-border-accent)' },
            '.cm-cursor': { borderLeftColor: 'var(--oria-text-primary)' },
          }),
        ],
      }),
    });
    viewRef.current = view;
    latest.current.onView(view);
    view.scrollDOM.scrollTop = latest.current.initialScroll.top;
    view.scrollDOM.scrollLeft = latest.current.initialScroll.left;
    view.focus();
    return () => {
      latest.current.onScroll(view.scrollDOM.scrollTop, view.scrollDOM.scrollLeft);
      latest.current.onView(null);
      viewRef.current = null;
      view.destroy();
    };
  }, [wrapping]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== props.value)
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value } });
  }, [props.value]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const wrappingEnabled = wrapping.get(view.state) === EditorView.lineWrapping;
    if (wrappingEnabled !== Boolean(props.wordWrap)) {
      view.dispatch({
        effects: wrapping.reconfigure(props.wordWrap ? EditorView.lineWrapping : []),
      });
    }
  }, [props.wordWrap, wrapping]);
  const { line, token } = props.goToLineRequest ?? {};
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || token === undefined || line === undefined || !Number.isFinite(line)) return;
    const { doc } = view.state;
    const position = doc.line(Math.max(1, Math.min(doc.lines, Math.trunc(line)))).from;
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: 'center', x: 'nearest' }),
    });
    view.focus();
  }, [line, token]);
  return (
    <div ref={host} data-oria-core-file-editor className="min-h-0 min-w-0 flex-1 overflow-hidden" />
  );
}
