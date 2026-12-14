import {
  Children,
  createContext,
  isValidElement,
  lazy,
  Suspense,
  useContext,
  type ReactNode,
} from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { markdownMathComponents, rehypeMarkdownMath } from '../../../shared/ui/MarkdownMath';
import type { Element, Root } from 'hast';
import { ExternalLink } from 'lucide-react';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import { remarkFileLinks } from '../../../shared/lib/remarkFileLinks';
import { isHttpOrHttpsUrl } from '../../../shared/lib/artifactPreviewKind';
import {
  localFilePath,
  markdownWindowsPath,
  resolveArtifactPath,
  artifactPathIdentities,
} from '../../../shared/lib/localArtifacts';
import {
  extractProposalArtifactPaths,
  isClosedProposalFence,
  parseProposalJson,
} from '../../../shared/lib/proposal';
import {
  ConnectorActionCard,
  isClosedConnectorActionFence,
  parseConnectorActionJson,
} from '../../../shared/ui/ConnectorActionCard';
import { ProposalCard } from '../../../shared/ui/ProposalCard';
import type { BotLanguage } from '../model/types';
import { useBotArtifactPreview } from './BotArtifactCards';
import { BotStageCanvasContext } from './BotStageCanvasContext';
import {
  PREVIEW_DIRECTIVE_PREFIX,
  remarkPreviewDirectives,
} from '../../../shared/lib/remarkPreviewDirectives';
import {
  normalizePreviewMarkdown,
  remarkUniquePreviewLinks,
} from '../../../shared/lib/previewDirectives';

import { FencedCodeBlock } from '../../../shared/ui/FencedCodeBlock';
import { remarkCjkMathGuard } from '../../../shared/lib/remarkCjkMathGuard';
import { isClosedMermaidFence } from '../../../shared/lib/closedMermaidFence';
import { MarkdownCallout } from '../../../shared/ui/MarkdownCallout';
import { remarkCallouts } from '../../../shared/lib/remarkCallouts';

const MermaidDiagram = lazy(() =>
  import('../../../shared/ui/MermaidDiagram').then((module) => ({ default: module.MermaidDiagram }))
);

const plugins = [
  remarkGfm,
  remarkMath,
  remarkCjkMathGuard,
  remarkPreviewDirectives,
  remarkCallouts,
  remarkFileLinks,
];

function rehypeBotArtifactGrid() {
  return (tree: Root) => {
    const children: Root['children'] = [];
    let paragraphs: Element[] = [];
    let links: Element[] = [];
    function flush() {
      if (links.length >= 2) {
        children.push({
          type: 'element',
          tagName: 'div',
          properties: { className: ['bot-artifact-cards'], dataMulti: 'true' },
          children: links,
        });
      } else children.push(...paragraphs);
      paragraphs = [];
      links = [];
    }
    for (const node of tree.children) {
      if (node.type === 'text' && !node.value.trim() && paragraphs.length) continue;
      if (node.type === 'element' && node.tagName === 'p') {
        const content = node.children.filter(
          (child) => child.type !== 'text' || child.value.trim()
        );
        const previews = content.filter(
          (child): child is Element =>
            child.type === 'element' &&
            child.tagName === 'a' &&
            String(child.properties.href).startsWith(PREVIEW_DIRECTIVE_PREFIX)
        );
        if (previews.length && previews.length === content.length) {
          paragraphs.push(node);
          links.push(...previews);
          continue;
        }
      }
      flush();
      children.push(node);
    }
    flush();
    tree.children = children;
  };
}

interface BotMarkdownProps {
  text: string;
  isStreaming?: boolean;
  language?: BotLanguage;
  profile?: string | null;
  sessionId?: string;
  conversationId?: string;
  workspace?: string | null;
  allowProposals?: boolean;
  onSubmitDecision?: (text: string) => void | Promise<void>;
  disabled?: boolean;
  superseded?: boolean;
  excludedPreviewPaths?: ReadonlySet<string>;
}

const MarkdownContext = createContext<{
  props: BotMarkdownProps;
  source: string;
  viewer: ReturnType<typeof useBotArtifactPreview>;
} | null>(null);

function BotFileChip({ path, children }: { path: string; children: ReactNode }) {
  const {
    props: { workspace },
    viewer,
  } = useContext(MarkdownContext)!;
  const resolved = isHttpOrHttpsUrl(path) ? path : resolveArtifactPath(path, workspace);
  return (
    <button
      type="button"
      className="bot-file-chip ncc-inline-file-link"
      title={resolved}
      onClick={() => viewer.preview(resolved)}
    >
      <FileTypeIcon path={resolved} size={14} />
      <span>{children}</span>
    </button>
  );
}

const markdownComponents: Components = {
  ...markdownMathComponents,
  blockquote: function BotMarkdownQuote({ children, node }) {
    const {
      props: { language = 'en' },
    } = useContext(MarkdownContext)!;
    return (
      <MarkdownCallout kind={node?.properties['data-callout']} language={language} variant="chat">
        {children}
      </MarkdownCallout>
    );
  },
  img: ({ src, alt, title }) => {
    const url = typeof src === 'string' ? src : '';
    if (isHttpOrHttpsUrl(url)) {
      return <img src={url} alt={alt} title={title} referrerPolicy="no-referrer" />;
    }
    // Route local images through the same session-bound viewer as file links.
    const file = localFilePath(url);
    return file ? <BotFileChip path={file}>{alt || file}</BotFileChip> : <span>{alt}</span>;
  },
  a: function BotMarkdownLink({ href, children, node: _node, ...anchor }) {
    const {
      props: { workspace },
      viewer,
    } = useContext(MarkdownContext)!;
    if (href?.startsWith(PREVIEW_DIRECTIVE_PREFIX)) {
      const path = decodeURIComponent(href.slice(PREVIEW_DIRECTIVE_PREFIX.length));
      const resolved = isHttpOrHttpsUrl(path) ? path : resolveArtifactPath(path, workspace);
      const name = isHttpOrHttpsUrl(resolved) ? new URL(resolved).pathname : resolved;
      const label = name.replaceAll('\\', '/').split('/').at(-1) || resolved;
      return <BotFileChip path={resolved}>{label}</BotFileChip>;
    }
    const file = href ? localFilePath(href) : null;
    if (file) return <BotFileChip path={file}>{children}</BotFileChip>;
    if (href && isHttpOrHttpsUrl(href)) {
      return (
        <a
          {...anchor}
          href={href}
          className="bot-external-link"
          onClick={(event) => {
            event.preventDefault();
            void viewer.openDefault(href);
          }}
        >
          {children}
          <ExternalLink size={10} aria-hidden="true" />
        </a>
      );
    }
    return <span>{children}</span>;
  },
  pre: function BotMarkdownBlock({ children, node }) {
    const { props, source } = useContext(MarkdownContext)!;
    const {
      language = 'en',
      profile,
      sessionId,
      conversationId,
      isStreaming,
      allowProposals,
      disabled,
      superseded,
      onSubmitDecision,
    } = props;
    const child = Children.toArray(children).find((item) =>
      isValidElement<{ className?: string; children?: ReactNode }>(item)
    );
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child))
      return <pre>{children}</pre>;
    const { className, children: code } = child.props;
    const value = String(code ?? '').replace(/\n$/, '');
    if (className === 'language-newcc-hygiene-plan') return null;
    const block = source.slice(node?.position?.start.offset ?? 0, node?.position?.end.offset ?? 0);
    if (className === 'language-mermaid') {
      const sourcePreview = (
        <pre>
          <code>{value}</code>
        </pre>
      );
      if (isStreaming && !isClosedMermaidFence(block)) return sourcePreview;
      return (
        <Suspense fallback={sourcePreview}>
          <MermaidDiagram chart={value} language={language} />
        </Suspense>
      );
    }
    if (
      (className === 'language-oria-proposal' || className === 'language-newcc-proposal') &&
      allowProposals &&
      onSubmitDecision
    ) {
      const closed = isClosedProposalFence(block);
      const proposal = closed ? parseProposalJson(value) : null;
      if (proposal) {
        return (
          <ProposalCard
            proposal={proposal}
            language={language}
            sessionId={sessionId}
            conversationId={conversationId}
            disabled={disabled}
            superseded={superseded}
            onSubmitDecision={onSubmitDecision}
          />
        );
      }
    }
    if (className === 'language-oria-connector-action') {
      const closed = isClosedConnectorActionFence(block);
      const connectorAction = closed ? parseConnectorActionJson(value) : null;
      if (connectorAction) {
        return (
          <ConnectorActionCard action={connectorAction} language={language} profile={profile} />
        );
      }
    }
    return (
      <FencedCodeBlock
        code={value}
        language={/(?:^|\s)language-(\S+)/.exec(className ?? '')?.[1]}
        uiLanguage={language}
      />
    );
  },
  table: ({ children, ...props }) => (
    <div className="bot-markdown-table-wrap">
      <table {...props}>{children}</table>
    </div>
  ),
  code: ({ className, children, node: _node, ...props }) => {
    const value = String(children).replace(/\n$/, '');
    // Only turn inline code into a clickable file chip when it looks like a real
    // path (contains a path separator or file:// / preview: scheme), so abstract
    // prose references like `package.json` or `index.ts` stay clean inline code.
    const looksLikePath = /[\\/]/.test(value) || /^(?:file:|preview:)/i.test(value);
    const file = !className && !value.includes('\n') && looksLikePath ? localFilePath(value) : null;
    if (file) return <BotFileChip path={file}>{value}</BotFileChip>;
    return (
      <code {...props} className={className}>
        {children}
      </code>
    );
  },
};

export function BotMarkdown(props: BotMarkdownProps) {
  const openStageCanvas = useContext(BotStageCanvasContext);
  const viewer = useBotArtifactPreview(props.language ?? 'en', props.sessionId, openStageCanvas);
  // Let Markdown collapse prose whitespace without changing fenced code contents.
  const source = normalizePreviewMarkdown(props.text.replace(/\r\n/g, '\n'));
  const excludedPaths =
    props.excludedPreviewPaths ??
    artifactPathIdentities(
      props.allowProposals && props.onSubmitDecision ? extractProposalArtifactPaths(source) : [],
      props.workspace
    );
  return (
    <div className="bot-message-text bot-markdown">
      <MarkdownContext.Provider value={{ props, source, viewer }}>
        <ReactMarkdown
          remarkPlugins={[
            ...plugins,
            [remarkUniquePreviewLinks, { workspace: props.workspace, excludedPaths }],
          ]}
          rehypePlugins={[rehypeMarkdownMath, rehypeBotArtifactGrid]}
          urlTransform={(url) => {
            const windowsPath = markdownWindowsPath(url);
            // Bot preview takes a filesystem path, without workbench line locations.
            if (windowsPath !== undefined) return windowsPath.replace(/#L\d+(?:-L?\d+)?$/i, '');
            return url.startsWith(PREVIEW_DIRECTIVE_PREFIX) || localFilePath(url)
              ? url
              : defaultUrlTransform(url);
          }}
          components={markdownComponents}
        >
          {source}
        </ReactMarkdown>
      </MarkdownContext.Provider>
      {viewer.overlay}
    </div>
  );
}
