import { compactFileLabel, InlineImagePreview, localImagePath } from './InlineArtifactPreview';
import { ExternalLink } from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from './CodeBlock';
import { MoleculeViewer } from '../../../shared/ui/MoleculeViewer';
import { LatexPreview } from '../../../shared/ui/LatexPreview';
import { remarkFileLinks } from './remarkFileLinks';
import { remarkWorkspaceFileLocations } from './remarkWorkspaceFileLocations';
import type { Components } from 'react-markdown';
import type { AppSettings } from '../../../types';
import type { WorkspaceTarget } from './workspaceNavigation';
import remarkMath from 'remark-math';
import { markdownMathComponents, rehypeMarkdownMath } from '../../../shared/ui/MarkdownMath';
import { DirectiveChip, DirectiveChipHoverContext, useDirectiveChipHover } from './DirectiveChip';
import { DirectiveChipActions, useDirectivePillHost } from './DirectiveChipActions';
import { remarkDirectiveChips, unwrapDirectiveValue } from './remarkDirectiveChips';
import { remarkCjkMathGuard } from '../../../shared/lib/remarkCjkMathGuard';
import { normalizeInlineListsInTree } from './remarkInlineListNormalization';
import type { ReactNode } from 'react';
import type { PhrasingContent, Root } from 'mdast';
import type { ElementContent } from 'hast';
import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useRef } from 'react';
import { visit } from 'unist-util-visit';
import { remarkStreamingFade, type StreamingFadeOptions } from './remarkStreamingFade';
import { resolveLocale } from '../../../shared/i18n';
import {
  ConnectorActionCard,
  isClosedConnectorActionFence,
  parseConnectorActionJson,
} from '../../../shared/ui/ConnectorActionCard';
import { ProposalCard } from '../../../shared/ui/ProposalCard';
import {
  extractProposalBlocks,
  isClosedProposalFence,
  parseProposalJson,
} from '../../../shared/lib/proposal';
import { isClosedMermaidFence } from '../../../shared/lib/closedMermaidFence';
import { MarkdownCallout } from '../../../shared/ui/MarkdownCallout';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import { remarkCallouts } from '../../../shared/lib/remarkCallouts';
import { ProposalDecisionContext } from './ProposalDecisionContext';
import {
  PREVIEW_DIRECTIVE_PREFIX,
  remarkPreviewDirectives,
} from '../../../shared/lib/remarkPreviewDirectives';
import { ArtifactPreviewCard } from '../../../shared/ui/ArtifactPreviewCard';
import { isDeliverableArtifactPath, markdownWindowsPath } from '../../../shared/lib/localArtifacts';
import { isWorkspaceTextFile, parseWorkspaceFileLink } from '../model/workspaceFileLink';
import { normalizePreviewMarkdown } from '../../../shared/lib/previewDirectives';
export { extractPreviewPaths } from '../../../shared/lib/previewDirectives';
import type { PluggableList } from 'unified';

const MermaidDiagram = lazy(() =>
  import('../../../shared/ui/MermaidDiagram').then((module) => ({ default: module.MermaidDiagram }))
);

interface MarkdownRendererProps {
  content: string;
  language: AppSettings['language'];
  onOpenFile?: (filePath: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  fileArtifacts?: FileArtifactTarget[];
  sessionId?: string;
  isStreaming?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
  /** 覆盖根节点排版类（text-lg leading-6 text-text-200 三件套被整体替换）。 */
  rootClassName?: string;
  components?: Components;
  wrapComponents?: (components: Components) => Components;
  onSubmitDecision?: (promptText: string) => void | Promise<void>;
  /** Reasoning and non-conversation previews must not expose executable proposals. */
  allowProposals?: boolean;
  /** The conversation owns these cards in its turn footer. */
  hoistProposals?: boolean;
  /** Only assistant conversation boundaries should opt into terminal prefill. */
  onRunInTerminal?: (command: string, sessionId: string, language: string) => void;
  /** Workbench collects these cards in its turn footer. Standalone renderers keep them inline. */
  hoistPreviewCards?: boolean;
}

export const PreviewArtifactHoistContext = createContext(false);

function linkText(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map(linkText).join('') : '';
}

/** Remove stray closing punctuation before HTML conversion encodes brackets. */
function remarkLinkClosers() {
  return (tree: Root) => {
    visit(tree, ['link', 'definition'] as const, (node) => {
      const { url } = node;
      if (!/^https?:\/\//i.test(url) || !/[)\]]$/.test(url)) return;
      let parens = 0;
      let brackets = 0;
      let end = 0;
      for (let index = 0; index < url.length; index += 1) {
        switch (url[index]) {
          case '(':
            parens += 1;
            break;
          case '[':
            brackets += 1;
            break;
          case ')':
            if (parens === 0) continue;
            parens -= 1;
            break;
          case ']':
            if (brackets === 0) continue;
            brackets -= 1;
            break;
        }
        end = index + 1;
      }
      node.url = url.slice(0, end);
    });
  };
}

/** AST transforms keep code literals and nested Markdown formatting intact. */
function remarkOutputFormatting() {
  return (tree: Root) => {
    normalizeInlineListsInTree(tree);
    visit(tree, 'text', (node, index, parent) => {
      if (!parent || index === undefined) return;
      const tokens = node.value.split(/(\[\d+\])/);
      if (tokens.length === 1) return;
      const nodes: PhrasingContent[] = [];
      for (const value of tokens.filter(Boolean)) {
        if (!/^\[\d+\]$/.test(value)) {
          nodes.push({ type: 'text', value });
          continue;
        }
        const citation: PhrasingContent = {
          type: 'emphasis',
          children: [{ type: 'text', value }],
          data: {
            hName: 'span',
            hProperties: { className: ['whitespace-nowrap'], 'data-citation': true },
          },
        };
        const previous = nodes.at(-1);
        // Keep one preceding word with its citation. For CJK retain only the
        // last character, so a whole unspaced sentence never becomes nowrap.
        const ending =
          previous?.type === 'text'
            ? /((?:[A-Za-z0-9][A-Za-z0-9_-]*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}가-힯])[,.;:!?，。；：！？)]*[\t ]+)$/u.exec(
                previous.value
              )
            : null;
        if (previous?.type === 'text' && ending) {
          previous.value = previous.value.slice(0, -ending[0].length);
          if (!previous.value) nodes.pop();
          nodes.push({
            type: 'emphasis',
            children: [{ type: 'text', value: ending[0] }, citation],
            data: {
              hName: 'span',
              hProperties: { className: ['whitespace-nowrap'], 'data-citation-group': true },
            },
          });
        } else nodes.push(citation);
      }
      parent.children.splice(index, 1, ...nodes);
      return index + nodes.length;
    });
  };
}

// Normalize the short form using Markdown source positions so examples, escaped
// directives and Windows path backslashes retain their original meaning.

export interface FileArtifactTarget {
  path: string;
  label: string;
}

const EMPTY_FILE_ARTIFACTS: FileArtifactTarget[] = [];

function normalizeArtifactPath(value: string): string {
  return value.trim().replaceAll('\\', '/');
}

export function resolveArtifactFilePath(
  label: string,
  artifacts: FileArtifactTarget[]
): string | undefined {
  const normalizedLabel = normalizeArtifactPath(label);
  const exactMatches = artifacts.filter(
    (artifact) => normalizeArtifactPath(artifact.path) === normalizedLabel
  );
  if (exactMatches.length === 1) return exactMatches[0].path;

  const basenameMatches = artifacts.filter((artifact) => {
    const basename = normalizeArtifactPath(artifact.path).split('/').at(-1);
    return artifact.label === label || basename === label;
  });
  return basenameMatches.length === 1 ? basenameMatches[0].path : undefined;
}

function createComponents(
  language: AppSettings['language'],
  onOpenFile?: (filePath: string) => void,
  onOpenSession?: (sessionId: string) => void,
  onNavigateWorkspace?: (target: WorkspaceTarget) => void,
  fileArtifacts: FileArtifactTarget[] = [],
  sessionId?: string,
  isStreaming?: boolean,
  onOpenArtifact?: (artifactId: string) => void,
  onStreamFadeEnd?: (key: string) => void,
  proposalSubmission?: {
    getContent: () => string;
    onSubmitDecision?: (promptText: string) => void | Promise<void>;
    isDisabled: () => boolean | undefined;
    isSuperseded: () => boolean | undefined;
  },
  onRunInTerminal?: (command: string, sessionId: string, language: string) => void,
  hoistPreviewCards = false
): Components {
  return {
    img: ({ src, alt }) => {
      const raw = typeof src === 'string' ? src : '';
      const path = localImagePath(raw);
      const resolved = resolveArtifactFilePath(path, fileArtifacts) ?? path;
      return (
        <InlineImagePreview path={resolved} alt={alt} sessionId={sessionId} onOpen={onOpenFile} />
      );
    },
    code: ({ className, children, node: _node, ...props }) => {
      const match = /language-([\w-]+)/.exec(className || '');
      const code = String(children).replace(/\n$/, '');
      // Detect file paths in inline code (backtick-enclosed)
      const inlineCode = String(children).trim();
      const hasPathSep = inlineCode.includes('/') || inlineCode.includes('\\');
      const isProtocol =
        /^(?:https?|ftp|file):\/\//i.test(inlineCode) || inlineCode.includes('://');
      const isIpLike = /^(?:\d{1,3}\.){3}\d{1,3}/.test(inlineCode); // 192.168.1.1...
      const looksLikeCommand =
        /(?:&&|\|\||[;|`$]|\n)/.test(inlineCode) ||
        /\s--?[a-z0-9]/i.test(inlineCode) ||
        /^(?:python\d*|node|npm|npx|yarn|pnpm|git|bash|sh|zsh|curl|cat|ls|cd|rm|cp|mv|mkdir|grep|rg|find|uv|pip|pytest|vitest)\s+/i.test(
          inlineCode
        );
      const hasFileExt = /\.[a-z]{1,10}(?:#L\d+(?:-L?\d+)?)?$/i.test(inlineCode);
      const looksLikePath =
        !match &&
        !isIpLike &&
        !looksLikeCommand &&
        hasPathSep &&
        (isWorkspaceTextFile(inlineCode) || (hasFileExt && !isProtocol && hasPathSep));
      if (match) {
        if (
          (match[1] === 'oria-proposal' || match[1] === 'newcc-proposal') &&
          proposalSubmission?.onSubmitDecision
        ) {
          const proposal = parseProposalJson(code);
          // CommonMark accepts an unclosed fence. Only upgrade an explicitly closed
          // block, even when the streamed JSON happens to be valid before its close.
          const start = _node?.position?.start.offset;
          const end = _node?.position?.end.offset;
          const source =
            start === undefined || end === undefined
              ? ''
              : proposalSubmission.getContent().slice(start, end);
          if (proposal && isClosedProposalFence(source)) {
            return (
              <ProposalCard
                key={`${sessionId ?? ''}:${proposal.id ?? JSON.stringify(proposal)}`}
                proposal={proposal}
                language={language === 'zh' ? 'zh' : 'en'}
                sessionId={sessionId}
                onSubmitDecision={proposalSubmission.onSubmitDecision}
                disabled={proposalSubmission.isDisabled() || isStreaming}
                superseded={proposalSubmission.isSuperseded()}
              />
            );
          }
        }
        if (match[1] === 'oria-connector-action') {
          const connectorAction = parseConnectorActionJson(code);
          const start = _node?.position?.start.offset;
          const end = _node?.position?.end.offset;
          const source =
            start === undefined || end === undefined
              ? ''
              : (proposalSubmission?.getContent().slice(start, end) ?? '');
          if (
            connectorAction &&
            (!isStreaming || !source || isClosedConnectorActionFence(source))
          ) {
            return (
              <ConnectorActionCard
                key={`connector:${connectorAction.connectorId}:${connectorAction.action ?? 'connect'}`}
                action={connectorAction}
                language={language === 'zh' ? 'zh' : 'en'}
              />
            );
          }
        }
        if (match[1] === 'newcc-hygiene-plan') return null;
        if (match[1] === 'mermaid') {
          if (isStreaming) {
            const start = _node?.position?.start.offset;
            const end = _node?.position?.end.offset;
            const source =
              start === undefined || end === undefined
                ? ''
                : (proposalSubmission?.getContent().slice(start, end) ?? '');
            if (!isClosedMermaidFence(source)) {
              return (
                <pre className="my-3 overflow-x-auto rounded-xl border border-border-subtle bg-panel p-4 text-xs text-text-400">
                  <code>{code}</code>
                </pre>
              );
            }
          }
          return (
            <Suspense
              fallback={
                <pre>
                  <code>{code}</code>
                </pre>
              }
            >
              <MermaidDiagram chart={code} language={language === 'zh' ? 'zh' : 'en'} />
            </Suspense>
          );
        }
        if (match[1] === 'latex') {
          return (
            <LatexPreview
              source={code}
              language={language === 'zh' ? ('zh' as const) : ('en' as const)}
            />
          );
        }
        const moleculeFormats = ['sdf', 'mol', 'pdb', 'xyz', 'cif'];
        if (moleculeFormats.includes(match[1])) {
          return (
            <MoleculeViewer
              data={code}
              format={match[1] as 'sdf' | 'mol' | 'pdb' | 'xyz' | 'cif'}
            />
          );
        }
        return (
          <CodeBlock
            code={code}
            language={match[1]}
            uiLanguage={language === 'zh' ? ('zh' as const) : ('en' as const)}
            sessionId={sessionId}
            isStreaming={isStreaming}
            onOpenArtifact={onOpenArtifact}
            onRunInTerminal={onRunInTerminal}
          />
        );
      }
      const artifactPath = resolveArtifactFilePath(inlineCode, fileArtifacts);
      const inlineFile = /^file:\/\//i.test(inlineCode)
        ? parseWorkspaceFileLink(inlineCode)
        : undefined;
      const openPath =
        artifactPath ??
        (looksLikePath
          ? inlineFile
            ? `${inlineFile.path}${inlineFile.fragment}`
            : inlineCode
          : undefined);
      if (openPath && onOpenFile) {
        const display = compactFileLabel(openPath, inlineCode);
        return (
          <button
            type="button"
            onClick={() => onOpenFile(openPath)}
            data-inline-file-chip
            data-file-artifact-link={artifactPath ? 'true' : undefined}
            data-file-artifact-path={artifactPath}
            title={openPath}
            aria-label={display === inlineCode ? undefined : openPath}
            className="ncc-inline-file-link"
          >
            <FileTypeIcon path={openPath} size={14} />
            <span>{display}</span>
          </button>
        );
      }
      // Codex 全局基座 code 规则（app-BY4JAmsE）：color/background/border-radius/padding unset → 裸 mono。
      return (
        <code className="font-mono break-words" {...props}>
          {children}
        </code>
      );
    },
    pre: ({ children }) => <>{children}</>,
    a: ({ href, children, node }) => {
      const hrefStr = (href ?? '').trim();
      if (hrefStr.startsWith(PREVIEW_DIRECTIVE_PREFIX)) {
        if (hoistPreviewCards) return null;
        const previewPath = decodeURIComponent(hrefStr.slice(PREVIEW_DIRECTIVE_PREFIX.length));
        if (isStreaming) {
          const display = compactFileLabel(previewPath);
          return (
            <button
              type="button"
              data-inline-file-chip
              title={previewPath}
              disabled={!onOpenFile}
              onClick={onOpenFile ? () => onOpenFile(previewPath) : undefined}
              className="ncc-inline-file-link disabled:cursor-default disabled:opacity-60"
            >
              <FileTypeIcon path={previewPath} size={14} />
              <span>{display}</span>
            </button>
          );
        }
        return (
          <ArtifactPreviewCard
            path={previewPath}
            language={resolveLocale(language)}
            sessionId={sessionId}
            onOpenPreview={onOpenFile}
          />
        );
      }
      if (hrefStr.startsWith('directiveRef:')) {
        const encoded = hrefStr.slice('directiveRef:'.length);
        const separator = encoded.indexOf(':');
        const kind = separator === -1 ? '' : encoded.slice(0, separator);
        const value =
          separator === -1
            ? ''
            : unwrapDirectiveValue(decodeURIComponent(encoded.slice(separator + 1)));
        return (
          <DirectiveRefLink kind={kind} value={value}>
            {children}
          </DirectiveRefLink>
        );
      }
      let filePath: string | undefined;
      if (hrefStr.startsWith('filePathLink:')) {
        filePath = hrefStr.slice('filePathLink:'.length);
      } else if (/^file:\/\//i.test(hrefStr)) {
        const file = parseWorkspaceFileLink(hrefStr);
        filePath = `${file.path}${file.fragment}`;
      } else if (
        hrefStr &&
        !hrefStr.startsWith('#') &&
        !hrefStr.startsWith('//') &&
        (!/^[a-z][a-z0-9+.-]*:/i.test(hrefStr) || /^[a-z]:[\\/]/i.test(hrefStr)) &&
        // An explicit Markdown destination supplies the path evidence for a bare filename.
        (isWorkspaceTextFile(`./${hrefStr}`) ||
          isDeliverableArtifactPath(hrefStr.split(/[?#]/, 1)[0]))
      ) {
        filePath = hrefStr;
      }
      if (filePath) {
        const label = node?.children.map(linkText).join('');
        const display = compactFileLabel(filePath, label);
        return (
          <button
            type="button"
            data-inline-file-chip
            title={filePath}
            aria-label={display === label ? undefined : filePath}
            disabled={!onOpenFile}
            onClick={onOpenFile ? () => onOpenFile(filePath) : undefined}
            className="ncc-inline-file-link disabled:cursor-default disabled:opacity-60"
          >
            <FileTypeIcon path={filePath} size={14} />
            <span>{display === label ? children : display}</span>
          </button>
        );
      }
      const internalWebPreview = onNavigateWorkspace && /^https?:\/\//i.test(hrefStr);
      const handleExternalClick = (e: React.MouseEvent) => {
        e.preventDefault();
        if (internalWebPreview) {
          onNavigateWorkspace({
            view: 'preview',
            previewUrl: hrefStr,
            placement: 'right',
            source: 'manual',
          });
        } else if (window.electronAPI?.openExternalUrl) {
          void window.electronAPI.openExternalUrl(hrefStr);
        } else {
          window.open(hrefStr, '_blank', 'noopener,noreferrer');
        }
      };
      return (
        <a
          className={`${/^https?:\/\//i.test(node?.children.map(linkText).join('') ?? '') ? 'break-all' : 'break-words'} text-accent-secondary underline underline-offset-2 hover:brightness-110`}
          href={hrefStr}
          onClick={hrefStr.startsWith('#') ? undefined : handleExternalClick}
        >
          {children}
          {!internalWebPreview && !hrefStr.startsWith('#') && (
            <ExternalLink size={10} className="ml-0.5 inline" aria-hidden="true" />
          )}
        </a>
      );
    },
    // Round 5B: increased list spacing to space-y-1.5, heading spacing mt-6 mb-2.5
    ul: ({ children, className }) => (
      <ul
        className={
          className?.includes('contains-task-list')
            ? 'mt-0 mb-3.5 last:mb-0 list-none space-y-1.5 p-0 leading-[1.75]'
            : 'mt-0 mb-3.5 last:mb-0 list-disc ps-[21px] leading-[1.75] space-y-1.5 [&_ul]:list-[circle] [&_ul_ul]:list-[square]'
        }
      >
        {children}
      </ul>
    ),
    ol: ({ children, start }) => (
      <ol
        start={typeof start === 'number' && start > 0 ? start : undefined}
        className="mt-0 mb-3.5 last:mb-0 list-decimal ps-6 leading-[1.75] space-y-1.5"
      >
        {children}
      </ol>
    ),
    // Round 5B: improved list item spacing, smart wrap for citation numbers
    li: ({ children, className }) => (
      <li
        className={
          className?.includes('task-list-item')
            ? 'grid list-none p-0 leading-[1.75] [grid-template-columns:auto_minmax(0,1fr)] [&>:first-child]:mt-1 [&>*:not(:first-child)]:col-start-2 [&>ul]:mt-2 [&>ul]:mb-0 [&>ol]:mt-2 [&>ol]:mb-0'
            : 'ps-0.5 leading-[1.75] break-words [&>ul]:mt-2 [&>ol]:mt-2 [&>ul]:mb-0 [&>ol]:mb-0 [&>*:first-child]:mt-0 [&>*:first-child]:mb-0 [&>*:last-child]:mb-0 [&>p+p]:mt-[11px]'
        }
      >
        {children}
      </li>
    ),
    // Codex _Blockquote_1ns57_246（§7.4，R2 值级）：无左边框 → 相对定位 + 4px 圆角竖条（after，8px 上下内缩）。
    blockquote: ({ children, node }) => (
      <MarkdownCallout
        variant="chat"
        kind={node?.properties['data-callout']}
        language={language === 'zh' ? 'zh' : 'en'}
        quoteClassName="relative m-0 mb-2 border-0 bg-transparent py-2 ps-6 not-italic leading-6 after:absolute after:start-0 after:inset-y-2 after:w-1 after:rounded-[2px] after:bg-border-strong after:content-['']"
      >
        {children}
      </MarkdownCallout>
    ),
    // 流式词级 fade 的收尾钩子：span 动画结束 → 属性记入 settled（类只摘不加，重渲染不复触发，§7.3）。
    span: ({ children, ...props }) => (
      <span
        {...props}
        onAnimationEnd={(e) => {
          const key = (e.currentTarget as HTMLElement).dataset.streamFadeKey;
          if (key) onStreamFadeEnd?.(key);
        }}
      >
        {children}
      </span>
    ),
    strong: ({ children }) => <strong className="text-text-100">{children}</strong>,
    // Keep a descending heading hierarchy with tighter spacing for subsection headings.
    h1: ({ children }) => (
      <h1 className="mt-6 mb-2.5 text-[24px] leading-[1.25] font-semibold break-words text-text-100">
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mt-6 mb-2.5 text-[20px] leading-[1.25] font-semibold break-words text-text-100">
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="mt-5 mb-2.5 text-[17px] leading-[22px] font-semibold break-words text-text-100">
        {children}
      </h3>
    ),
    h4: ({ children }) => (
      <h4 className="mt-4 mb-2.5 text-[16px] leading-[22px] font-semibold break-words text-text-100">
        {children}
      </h4>
    ),
    h5: ({ children }) => (
      <h5 className="mt-4 mb-2.5 text-[15px] leading-[20px] font-semibold break-words text-text-100">
        {children}
      </h5>
    ),
    h6: ({ children }) => (
      <h6 className="mt-4 mb-2.5 text-[15px] leading-[20px] font-semibold break-words text-text-100">
        {children}
      </h6>
    ),
    // Round 5B Typography Upgrade: increased line-height to 1.75, paragraph spacing to mb-3.5, break-words
    p: ({ children }) => (
      <p className="mt-0 mb-3.5 font-normal leading-[1.75] break-words [text-autospace:normal] [font-variant-numeric:tabular-nums] [&:has(+ul)]:mb-3.5 [&:has(+ol)]:mb-3.5">
        {children}
      </p>
    ),
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto rounded-xl border border-border bg-[hsl(var(--z6)/0.026)]">
        <table className="w-full border-separate border-spacing-0 text-sm tabular-nums [text-autospace:normal] [&_tbody_tr:nth-child(even)]:bg-[hsl(var(--z6)/0.025)] [&_tbody_tr:hover]:bg-[hsl(var(--z6)/0.05)]">
          {children}
        </table>
      </div>
    ),
    th: ({ children, style, align }) => (
      <th
        style={{
          ...style,
          textAlign:
            align === 'left' || align === 'center' || align === 'right' ? align : style?.textAlign,
        }}
        className="border-b border-border bg-[hsl(var(--z6)/0.035)] px-4 py-2 text-left font-medium break-words"
      >
        {children}
      </th>
    ),
    td: ({ children, style, align }) => (
      <td
        style={{
          ...style,
          textAlign:
            align === 'left' || align === 'center' || align === 'right' ? align : style?.textAlign,
        }}
        className="border-b border-border px-4 py-2 break-words"
      >
        {children}
      </td>
    ),
    // Codex _HorizontalRule_1ns57_288（§9.2）：clear both + 28px + border-top 1px
    // （--border-medium=--color-border-strong，§7.4 同链）+ height 0；_HorizontalRule+*{margin-top:0}。
    hr: () => (
      <hr className="clear-both my-7 h-0 border-0 border-t border-border-strong [&+*]:mt-0" />
    ),
  };
}

/** Keep renderer-internal marker URLs intact; other URLs use the default
 *  safe-protocol transform (http(s), mailto, etc.). */
function urlTransformForRenderer(value: string, key: string): string {
  // Resolve drive paths before the safe-protocol filter treats “C:” as a scheme.
  const windowsPath = markdownWindowsPath(value);
  if (windowsPath === '') return '';
  if (windowsPath || /^file:\/\//i.test(value)) {
    const file = parseWorkspaceFileLink(windowsPath ?? value);
    return key === 'src' ? file.path : `filePathLink:${file.path}${file.fragment}`;
  }
  if (
    value.startsWith(PREVIEW_DIRECTIVE_PREFIX) ||
    value.startsWith('directiveRef:') ||
    value.startsWith('filePathLink:')
  )
    return value;
  return defaultUrlTransform(value);
}

const rehypePlugins = [rehypeMarkdownMath];

export function MarkdownRenderer({
  content,
  language,
  onOpenFile,
  onOpenSession,
  onNavigateWorkspace,
  fileArtifacts = EMPTY_FILE_ARTIFACTS,
  sessionId,
  isStreaming,
  onOpenArtifact,
  rootClassName,
  components: overrides,
  wrapComponents,
  onSubmitDecision,
  allowProposals = true,
  hoistProposals = false,
  onRunInTerminal,
  hoistPreviewCards,
}: MarkdownRendererProps) {
  const locale = resolveLocale(language);
  const workbenchHoistsPreviews = useContext(PreviewArtifactHoistContext);
  const previewContent = useMemo(() => {
    if (!hoistProposals) return normalizePreviewMarkdown(content);
    const blocks = extractProposalBlocks(content);
    let cursor = 0;
    let prose = '';
    for (const { start, end } of blocks) {
      prose += content.slice(cursor, start) + '\n\n';
      cursor = end;
    }
    return normalizePreviewMarkdown(prose + content.slice(cursor));
  }, [content, hoistProposals]);
  const threadProposal = useContext(ProposalDecisionContext);
  const { anchor, actions, handleChipHover, hidePill, hideSoon, cancelHide } = useDirectivePillHost(
    { onOpenFile, onOpenSession },
    locale
  );

  // 流式 fade settled 集合（§7.3）：动画结束的 span key 记入后，后续渲染不再挂动画类（类只摘不加）。
  const settledRef = useRef<Set<string>>(new Set());
  // 内容非纯追加（切到新消息）时重置：词序号从 0 重新计数，旧 key 会与新消息首段撞号。
  const lastContentRef = useRef<string | null>(null);
  if (lastContentRef.current !== null && !content.startsWith(lastContentRef.current)) {
    settledRef.current.clear();
  }
  lastContentRef.current = content;

  // Source positions and volatile callbacks must read the latest props via refs
  // without changing `markdownComponents` identity on every streaming token
  // (changing component identity causes React to unmount/remount Mermaid & card blocks).
  const previewContentRef = useRef(previewContent);
  previewContentRef.current = previewContent;
  const submitDecision = onSubmitDecision ?? threadProposal.onSubmitDecision;
  const hoistPreviews = hoistPreviewCards ?? workbenchHoistsPreviews;
  const volatileRef = useRef({
    onOpenFile,
    onOpenSession,
    onNavigateWorkspace,
    fileArtifacts,
    onOpenArtifact,
    submitDecision,
    threadProposal,
    onRunInTerminal,
  });
  volatileRef.current = {
    onOpenFile,
    onOpenSession,
    onNavigateWorkspace,
    fileArtifacts,
    onOpenArtifact,
    submitDecision,
    threadProposal,
    onRunInTerminal,
  };
  const stableOnOpenFile = useCallback(
    (path: string) => volatileRef.current.onOpenFile?.(path),
    []
  );
  const stableOnOpenSession = useCallback(
    (id: string) => volatileRef.current.onOpenSession?.(id),
    []
  );
  const stableOnNavigateWorkspace = useCallback(
    (target: WorkspaceTarget) => volatileRef.current.onNavigateWorkspace?.(target),
    []
  );
  const stableOnOpenArtifact = useCallback(
    (id: string) => volatileRef.current.onOpenArtifact?.(id),
    []
  );
  const stableSubmitDecision = useCallback(
    (promptText: string) => volatileRef.current.submitDecision?.(promptText),
    []
  );
  const stableOnRunInTerminal = useCallback(
    (cmd: string, sid: string, lang: string) =>
      volatileRef.current.onRunInTerminal?.(cmd, sid, lang),
    []
  );
  const hasOpenFile = Boolean(onOpenFile);
  const hasOpenSession = Boolean(onOpenSession);
  const hasNavigateWorkspace = Boolean(onNavigateWorkspace);
  const hasOpenArtifact = Boolean(onOpenArtifact);
  const hasSubmitDecision = Boolean(submitDecision);
  const hasRunInTerminal = Boolean(onRunInTerminal);
  const fileArtifactCount = fileArtifacts.length;
  // Keep component identities stable until the artifact count changes.
  const artifactSnapshot = useMemo(
    () => ({ count: fileArtifactCount, artifacts: volatileRef.current.fileArtifacts }),
    [fileArtifactCount]
  );
  const markdownComponents = useMemo(() => {
    const components = createComponents(
      language,
      hasOpenFile ? stableOnOpenFile : undefined,
      hasOpenSession ? stableOnOpenSession : undefined,
      hasNavigateWorkspace ? stableOnNavigateWorkspace : undefined,
      artifactSnapshot.artifacts,
      sessionId,
      isStreaming,
      hasOpenArtifact ? stableOnOpenArtifact : undefined,
      (key) => settledRef.current.add(key),
      {
        getContent: () => previewContentRef.current,
        onSubmitDecision: allowProposals && hasSubmitDecision ? stableSubmitDecision : undefined,
        isDisabled: () => volatileRef.current.threadProposal.disabled,
        isSuperseded: () => volatileRef.current.threadProposal.superseded,
      },
      hasRunInTerminal ? stableOnRunInTerminal : undefined,
      hoistPreviews
    );
    const merged = overrides ? { ...components, ...overrides } : components;
    return { ...(wrapComponents?.(merged) ?? merged), ...markdownMathComponents };
  }, [
    language,
    hasOpenFile,
    stableOnOpenFile,
    hasOpenSession,
    stableOnOpenSession,
    hasNavigateWorkspace,
    stableOnNavigateWorkspace,
    artifactSnapshot,
    sessionId,
    isStreaming,
    hasOpenArtifact,
    stableOnOpenArtifact,
    allowProposals,
    hasSubmitDecision,
    stableSubmitDecision,
    hasRunInTerminal,
    stableOnRunInTerminal,
    hoistPreviews,
    overrides,
    wrapComponents,
  ]);
  const remarkPlugins = useMemo<PluggableList>(() => {
    const fadePlugins: [typeof remarkStreamingFade, StreamingFadeOptions][] = isStreaming
      ? [
          [
            remarkStreamingFade,
            { isStreaming: true, isSettled: (key) => settledRef.current.has(key) },
          ],
        ]
      : [];
    return [
      remarkGfm,
      remarkLinkClosers,
      remarkOutputFormatting,
      remarkMath,
      remarkPreviewDirectives,
      remarkCallouts,
      remarkCjkMathGuard,
      remarkDirectiveChips,
      remarkWorkspaceFileLocations,
      remarkFileLinks,
      ...fadePlugins,
    ];
  }, [isStreaming]);

  return (
    <div
      data-markdown-animated={isStreaming ? 'true' : undefined}
      className={
        // Codex 排版变量体系：chat 上下文覆盖 --markdown-font-size 为
        // --codex-chat-font-size:16px, line-height 为 calc(16px+8px)=24px。
        // text-lg = 16px/24px（tailwind.config 自定义 scale），对齐 Codex。
        (rootClassName ?? 'text-lg leading-6 text-text-200') +
        ' break-words [text-autospace:normal] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
      }
    >
      <DirectiveChipHoverContext.Provider value={{ actions, locale, onChipHover: handleChipHover }}>
        <ReactMarkdown
          components={markdownComponents}
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          urlTransform={urlTransformForRenderer}
        >
          {previewContent}
        </ReactMarkdown>
        <DirectiveChipActions
          anchor={anchor}
          locale={locale}
          onMouseEnter={cancelHide}
          onMouseLeave={hideSoon}
          onRun={(next) => {
            next.action.run(next.value);
            hidePill();
          }}
        />
      </DirectiveChipHoverContext.Provider>
    </div>
  );
}

interface DirectiveRefLinkProps {
  kind: string;
  value: string;
  children: ReactNode;
}

function DirectiveRefLink({ kind, value, children }: DirectiveRefLinkProps) {
  const hover = useDirectiveChipHover();
  const action = hover?.actions[kind];
  return (
    <DirectiveChip
      kind={kind}
      value={value}
      display={String(children)}
      action={action}
      onHoverChange={
        hover ? (hovered, rect) => hover.onChipHover(kind, value, hovered, rect) : undefined
      }
    />
  );
}
