import { ExternalKnowledgeSources } from '../../memory-starmap';
import { EnginesRoutingSettingsSection } from './EnginesRoutingSettingsSection';
import {
  ConnectorGuide,
  SetupLink,
  WorkspaceImport,
  useConnectorCredentials,
} from './ConnectorGuide';
import {
  connectorRoute,
  websiteForConnector,
} from '../../../../electron/shared/connector-discovery';
import {
  setupKind,
  setupLabels,
  setupPriority,
  prefersTemplate,
  reusableKeys,
  type SetupKind,
} from '../model/connectorSetup';
import {
  integrations,
  connectorGroups,
  inGroup,
  fieldNames,
  fieldHints,
  publicFields,
  oauthGuide,
  googleClient,
  type ConnectorGroup,
} from '../model/connectorIntegrations';
import { SearchConnections } from './SearchConnections';
import { GoogleSuperGuide, googleWorkspaceServices } from './GoogleWorkspaceOptions';
import { ConnectorBrowserOption } from './ConnectorBrowserOption';
import { McpProfileContext } from '../../../shared/lib/mcpProfile';
import { RpeVersionPanel } from './RpeVersionPanel';
import { useRpeComponent } from './useRpeComponent';
import { LocalConnections } from './LocalConnections';
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Plus, Search, X } from 'lucide-react';

import { sanitizeBrandDisplayText } from '../../../shared/brand';
import {
  CAPABILITIES_CHANGED_EVENT,
  isManagedBuiltinConnector,
  normalizeCapabilityId,
  notifyCapabilitiesChanged,
} from '../../../shared/lib/capabilityLifecycle';
import { useReducedMotion } from '../../../shared/motion/useReducedMotion';
import {
  Button,
  Modal,
  SegmentedControl,
  Select,
  SettingsStateRow,
  Toggle,
} from '../../../shared/ui';
import {
  consumePendingConnectorInspect,
  subscribeConnectorInspect,
} from '../../../shared/lib/connectorNavigation';
import {
  CONNECTOR_STOREFRONT,
  CONNECTOR_STOREFRONT_SHELVES,
  type ConnectorStorefrontItem,
  type ConnectorTier,
} from '../model/connectorStorefrontCatalog';
import type { AppSettings } from '../../../types';
import { ConnectorBrandIcon, resolveBrandIconKey } from './ConnectorBrandIcons';
import {
  ConnectorInstallAuditModal,
  type ConnectorInstallAuditPreview,
} from './ConnectorInstallAuditModal';
import { McpBrandIcon } from '../../../shared/ui/McpBrandIcons';
import { GitHubDevicePrompt } from './GitHubDevicePrompt';
import './connector-storefront.css';

interface ConnectorStorefrontSectionProps {
  language: AppSettings['language'];
  labels: Record<string, string>;
}

type Locale = 'zh' | 'en';
type DesktopApi = NonNullable<Window['electronAPI']>;
type McpApi = NonNullable<DesktopApi['oriaCore']>;
type Catalog = Awaited<ReturnType<McpApi['getHubMcpCatalog']>>;
type CustomServerInput = Parameters<McpApi['addHubMcpServer']>[0];
type RpeStatus = Awaited<ReturnType<DesktopApi['rpeWorkflow']['getStatus']>>;

interface Capability extends ConnectorStorefrontItem {
  entry?: Catalog['entries'][number];
  server?: Catalog['servers'][number];
}

function isGoogleSuper(item: Capability) {
  return (
    item.entry?.name === 'google-super' &&
    item.entry.transport === 'http' &&
    item.entry.authType === 'oauth' &&
    (!item.server ||
      (item.server.name === 'google-super' &&
        item.server.url === 'https://connect.composio.dev/mcp' &&
        item.server.auth === 'oauth'))
  );
}

const manualSignIn = {
  github: { zh: '使用个人访问令牌', en: 'Use a personal access token' },
  x: { zh: '使用应用令牌', en: 'Use an app-only token' },
  microsoft: { zh: '使用 Graph 访问令牌', en: 'Use a Graph access token' },
  google: { zh: '高级选项 · 使用自己的 Google 应用', en: 'Advanced · Use your own Google app' },
};

function alternativeRoute(
  id: string,
  catalog: boolean,
  google: boolean,
  developerApp: boolean,
  locale: Locale
) {
  const zh = locale === 'zh';
  if (id === 'feishu') {
    if (catalog) return zh ? '高级选项 · 使用飞书自建应用' : 'Advanced · Use a Feishu app';
    return zh ? '返回飞书个人账号授权' : 'Back to Feishu account sign-in';
  }
  if (google) {
    if (catalog) return zh ? '高级选项 · 使用本机 Workspace MCP' : 'Advanced · Local Workspace MCP';
    return zh ? '返回 Google 官方直连' : 'Back to Google direct setup';
  }
  if (catalog && (id === 'github' || id === 'x')) return manualSignIn[id][locale];
  if (developerApp)
    return zh ? '高级选项 · 使用自建 OAuth 应用' : 'Advanced · Use your own OAuth app';
  return zh ? '返回网页授权' : 'Back to browser sign-in';
}

const CUSTOM_CONNECTOR_BUSY = Symbol('custom connector');

const TIERS: readonly ConnectorTier[] = ['bundled', 'mcp'];
const TIER_TITLES = {
  bundled: { zh: '内置基座', en: 'Bundled capabilities' },
  mcp: { zh: 'MCP 服务', en: 'MCP services' },
};

const HERO_SPOTLIGHT_IDS = [
  'rpe-harness',
  'github',
  'notion',
  'linear',
  'figma',
  'supabase',
] as const;

const HERO_TILE_LAYOUT: ReadonlyArray<{
  rot: string;
  dur: string;
  delay: string;
  offsetClass: string;
}> = [
  { rot: '-4deg', dur: '5.2s', delay: '0s', offsetClass: 'translate-y-1' },
  { rot: '3deg', dur: '6.0s', delay: '0.4s', offsetClass: '-translate-y-2' },
  { rot: '-2deg', dur: '5.6s', delay: '0.8s', offsetClass: 'translate-y-1' },
  { rot: '4deg', dur: '6.2s', delay: '0.3s', offsetClass: 'translate-y-2' },
  { rot: '-3deg', dur: '5.4s', delay: '0.7s', offsetClass: '-translate-y-1' },
  { rot: '2deg', dur: '5.8s', delay: '1.1s', offsetClass: 'translate-y-1' },
];

function mergeCapabilities(catalog: Catalog | null, locale: Locale): Capability[] {
  const capabilities = new Map<string, Capability>();
  const aliases = new Map<string, string>();
  const add = (item: Capability) => {
    const id = normalizeCapabilityId(item.id);
    capabilities.set(id, item);
    aliases.set(id, id);
    if (item.mcpCatalogId) aliases.set(normalizeCapabilityId(item.mcpCatalogId), id);
  };
  const find = (name: string) => capabilities.get(aliases.get(normalizeCapabilityId(name)) ?? '');

  for (const item of CONNECTOR_STOREFRONT) add({ ...item });
  for (const entry of catalog?.entries ?? []) {
    if (isManagedBuiltinConnector(entry.name)) continue;
    const item = find(entry.name);
    if (item) {
      if (item.tier === 'mcp') item.entry = entry;
      continue;
    }
    const info = integrations.get(entry.name);
    const extra = extraMcpItem(entry.name, entry.transport, entry.description);
    if (info) {
      extra.name = locale === 'en' ? (info.enName ?? info.name) : info.name;
      extra.zhDescription = info.zh;
      extra.enDescription = info.en;
      extra.shelf =
        info.group === 'social' ? 2 : info.group === 'dev' || info.group === 'storage' ? 5 : 3;
    }
    add({ ...extra, entry });
  }
  for (const server of catalog?.servers ?? []) {
    if (isManagedBuiltinConnector(server.name)) continue;
    const item = find(server.name);
    if (item) {
      if (item.entry?.name === 'google-super' && !isGoogleSuper({ ...item, server })) {
        // A custom server can occupy this name. Never attach a third-party sign-in
        // or the catalog's permission claims to a different URL or auth method.
        add({ ...extraMcpItem(server.name, server.transport), server });
      } else if (item.tier === 'mcp') item.server = server;
      continue;
    }
    add({ ...extraMcpItem(server.name, server.transport), server });
  }
  return [...capabilities.values()];
}

function extraMcpItem(
  name: string,
  transport: string,
  description?: string
): ConnectorStorefrontItem {
  return {
    id: name,
    name,
    zhDescription: description || `${transport} MCP 服务`,
    enDescription: description || `${transport} MCP service`,
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#3B82F6',
    iconKey: name,
  };
}

function displayError(cause: unknown, language: Locale, fallback?: string): string {
  if (cause instanceof ConnectorInputError) return cause.message;
  const message = cause instanceof Error ? cause.message : String(cause);
  const zh = language === 'zh';
  if (message.startsWith('GitHub sign-in:')) {
    if (message.endsWith('expired_token'))
      return zh ? '短码已过期，请重新登录。' : 'The code expired. Sign in again.';
    if (message.endsWith('access_denied'))
      return zh ? '已拒绝 GitHub 授权。' : 'GitHub authorization was declined.';
    if (message.endsWith('device_flow_disabled'))
      return zh
        ? '此应用尚未启用 GitHub 设备登录。'
        : 'This GitHub app has not enabled device sign-in.';
    return zh
      ? 'GitHub 登录未完成，请检查网络和应用权限。'
      : 'GitHub sign-in failed. Check your connection and app permissions.';
  }
  if (/timeout|timed out|ETIMEDOUT|超时/i.test(message))
    return zh
      ? '连接器响应超时，请稍后重试。'
      : 'The connector took too long to respond. Try again shortly.';
  if (
    /unauthorized|forbidden|credential|authentication|authorization failed|\b40[13]\b/i.test(
      message
    )
  )
    return zh
      ? '连接器授权未通过，请检查凭据后重试。'
      : 'Authorization failed. Check your credentials and try again.';
  if (/ENOTFOUND|ECONN|network|fetch|offline/i.test(message))
    return zh
      ? '无法连接到服务，请检查网络后重试。'
      : 'Could not reach the service. Check your connection and try again.';
  if (/command not found|ENOENT|not recognized/i.test(message))
    return zh
      ? '找不到启动所需的程序，请检查安装和命令。'
      : 'A program needed to start the connector is missing. Check the installation and command.';
  if (/already exists|duplicate/i.test(message))
    return zh
      ? '已有同名连接器，请换一个名称。'
      : 'A connector with this name already exists. Choose a different name.';
  if (/invalid|validation|required|missing/i.test(message))
    return zh
      ? '连接器设置未被接受，请检查填写的内容。'
      : 'The connector settings were rejected. Check the values and try again.';
  return (
    fallback ??
    (zh
      ? '连接器暂时无法完成请求，请稍后重试。'
      : 'The connector could not complete the request. Try again shortly.')
  );
}

function waitForPoll(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 750));
}

class ConnectorInputError extends Error {}

export function parseCustomConnector(text: string, language: Locale = 'en'): CustomServerInput {
  const zh = language === 'zh';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConnectorInputError(
      zh ? '这段 JSON 格式有误，请检查后重试。' : 'Check the JSON formatting and try again.'
    );
  }
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const servers =
    isRecord(parsed) &&
    isRecord(parsed.mcpServers) &&
    typeof parsed.mcpServers.command !== 'string' &&
    typeof parsed.mcpServers.url !== 'string'
      ? parsed.mcpServers
      : parsed;
  const entries = isRecord(servers) ? Object.entries(servers) : [];
  const [name, config] = entries[0] ?? [];
  if (entries.length !== 1 || !name?.trim() || !isRecord(config)) {
    throw new ConnectorInputError(
      zh ? '请一次导入一个带名称的连接器。' : 'Import one named connector at a time.'
    );
  }
  const { command, args, url, env } = config;
  if (
    Boolean(command) === Boolean(url) ||
    (command !== undefined && (typeof command !== 'string' || !command.trim())) ||
    (url !== undefined && (typeof url !== 'string' || !url.trim())) ||
    (args !== undefined && (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string'))) ||
    Object.keys(config).some((key) => !['command', 'args', 'url', 'env'].includes(key))
  ) {
    throw new ConnectorInputError(
      zh
        ? '请输入启动命令（可带参数）或连接地址，并检查配置字段。'
        : 'Enter a command with optional arguments or a URL, and check the configuration fields.'
    );
  }
  let environment: Record<string, string> | undefined;
  if (env !== undefined) {
    if (!isRecord(env) || !Object.values(env).every((value) => typeof value === 'string')) {
      throw new ConnectorInputError(
        zh
          ? '环境变量的值需要用引号括起来。'
          : 'Use quoted strings for environment variable values.'
      );
    }
    environment = env as Record<string, string>;
  }
  return { profile: null, name, command, args, url, ...(environment && { env: environment }) };
}

function FeaturedHeroBanner({
  items,
  language,
  renderActions,
  onInspect,
}: {
  items: readonly Capability[];
  language: 'zh' | 'en';
  renderActions: (item: Capability) => ReactNode;
  onInspect: (item: ConnectorStorefrontItem) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const reducedMotion = useReducedMotion();
  const paused = hovered || focusWithin || reducedMotion;

  useEffect(() => {
    if (paused || items.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % items.length);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [paused, items.length]);

  const activeItem = items[activeIndex] ?? items[0];
  if (!activeItem) return null;

  const description = sanitizeBrandDisplayText(
    language === 'zh' ? activeItem.zhDescription : activeItem.enDescription,
    language
  );

  return (
    <div
      data-featured-spotlight
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (relatedTarget instanceof Node && currentTarget.contains(relatedTarget)) return;
        setFocusWithin(false);
      }}
      className="ncc-store-hero grid grid-cols-1 md:grid-cols-[1.15fr_1fr]"
    >
      <div className="ncc-store-hero-stage flex min-h-[208px] items-center justify-center px-6 py-7">
        <div className="ncc-store-hero-glow" aria-hidden="true" />
        <div className="relative z-10 grid grid-cols-3 gap-x-6 gap-y-4">
          {items.map((heroItem, idx) => {
            const tileMeta = HERO_TILE_LAYOUT[idx % HERO_TILE_LAYOUT.length];
            const isSelected = idx === activeIndex;
            return (
              <button
                key={heroItem.id}
                type="button"
                data-active={isSelected ? 'true' : 'false'}
                aria-label={sanitizeBrandDisplayText(heroItem.name, language)}
                onClick={() => setActiveIndex(idx)}
                className={`ncc-store-hero-tile ${tileMeta.offsetClass}`}
                style={
                  {
                    '--tile-rot': tileMeta.rot,
                    '--tile-dur': tileMeta.dur,
                    '--tile-delay': tileMeta.delay,
                  } as CSSProperties
                }
              >
                <ConnectorBrandIcon id={heroItem.id} size={34} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col justify-between gap-4 p-6">
        <div>
          <span className="text-[11px] font-medium uppercase tracking-wider text-text-400">
            {language === 'zh' ? '精选推荐' : 'Featured'}
          </span>
          <h3 className="mt-1.5 text-lg font-semibold tracking-tight text-text-100">
            {sanitizeBrandDisplayText(activeItem.name, language)}
          </h3>
          <p className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-text-300">
            {description}
          </p>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {renderActions(activeItem)}
            <Button size="sm" variant="secondary" onClick={() => onInspect(activeItem)}>
              {language === 'zh' ? '详情' : 'Details'}
            </Button>
          </div>

          <div className="flex items-center gap-1.5" role="tablist" aria-label="Featured items">
            {items.map((dotItem, idx) => (
              <button
                key={dotItem.id}
                type="button"
                role="tab"
                aria-selected={idx === activeIndex}
                aria-label={sanitizeBrandDisplayText(dotItem.name, language)}
                onClick={() => setActiveIndex(idx)}
                className={`h-1.5 rounded-full transition-all ${
                  idx === activeIndex ? 'w-4 bg-accent' : 'w-1.5 bg-text-500/40 hover:bg-text-400'
                }`}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function CustomConnectorModal({
  open,
  onClose,
  language,
  onAdd,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  language: 'zh' | 'en';
  onAdd: (input: CustomServerInput) => Promise<void>;
  busy: boolean;
}) {
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('');
  const [url, setUrl] = useState('');
  const [jsonInput, setJsonInput] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    setError('');
    const zh = language === 'zh';
    try {
      if (mode === 'json') {
        await onAdd(parseCustomConnector(jsonInput, language));
      } else {
        const parts = command.trim().split(/\s+/);
        if (!name.trim() || (transport === 'stdio' ? !parts[0] : !url.trim())) {
          setError(zh ? '请填写名称和连接信息。' : 'Enter a name and connection details.');
          return;
        }
        await onAdd({
          profile: null,
          name: name.trim(),
          ...(transport === 'stdio'
            ? { command: parts[0], args: parts.slice(1) }
            : { url: url.trim() }),
        });
      }
      onClose();
    } catch (error) {
      setError(displayError(error, language));
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={language === 'zh' ? '添加自定义连接器' : 'Add Custom Connector'}
      size="md"
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl
          value={mode}
          onChange={(v) => setMode(v as 'form' | 'json')}
          options={[
            { value: 'form', label: language === 'zh' ? '表单配置' : 'Form' },
            { value: 'json', label: language === 'zh' ? 'JSON 导入' : 'JSON Import' },
          ]}
        />

        {mode === 'form' ? (
          <div className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-text-300">
                {language === 'zh' ? '名称' : 'Name'}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="my-mcp-server"
                className="w-full rounded-md border border-border bg-control px-3 py-1.5 text-sm text-text-100 outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-text-300">
                {language === 'zh' ? '传输协议' : 'Transport'}
              </label>
              <SegmentedControl
                value={transport}
                onChange={(v) => setTransport(v as 'stdio' | 'http')}
                options={[
                  { value: 'stdio', label: 'Stdio' },
                  { value: 'http', label: 'HTTP / SSE' },
                ]}
              />
            </div>

            {transport === 'stdio' ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-text-300">
                  {language === 'zh' ? '命令' : 'Command'}
                </label>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx -y @modelcontextprotocol/server-filesystem"
                  className="w-full rounded-md border border-border bg-control px-3 py-1.5 text-sm text-text-100 outline-none focus:border-accent"
                />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-medium text-text-300">URL</label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/sse"
                  className="w-full rounded-md border border-border bg-control px-3 py-1.5 text-sm text-text-100 outline-none focus:border-accent"
                />
              </div>
            )}
          </div>
        ) : (
          <div>
            <label className="mb-1 block text-xs font-medium text-text-300">
              {language === 'zh' ? '粘贴 MCP 配置 JSON' : 'Paste MCP config JSON'}
            </label>
            <textarea
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              rows={6}
              placeholder={`{\n  "my-server": {\n    "command": "npx",\n    "args": ["-y", "@org/mcp-server"]\n  }\n}`}
              className="w-full rounded-md border border-border bg-control p-2.5 font-mono text-xs text-text-100 outline-none focus:border-accent"
            />
          </div>
        )}

        {error ? <SettingsStateRow state="error" title={error} /> : null}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {language === 'zh' ? '取消' : 'Cancel'}
          </Button>
          <Button variant="primary" onClick={() => void handleSubmit()} disabled={busy}>
            {busy
              ? language === 'zh'
                ? '正在添加…'
                : 'Adding…'
              : language === 'zh'
                ? '添加'
                : 'Add'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function ConnectorStorefrontSection(props: ConnectorStorefrontSectionProps) {
  const profile = useContext(McpProfileContext);
  return <ProfileStorefront key={profile ?? ''} {...props} profile={profile} />;
}

function ProfileStorefront({
  language,
  profile,
}: ConnectorStorefrontSectionProps & { profile: string | null }) {
  const locale = language === 'zh' ? 'zh' : 'en';
  const zh = locale === 'zh';
  const [tab, setTab] = useState<'discover' | 'installed' | 'local' | 'search' | 'knowledge'>(
    'discover'
  );
  const [showEngines, setShowEngines] = useState(false);
  const [group, setGroup] = useState<ConnectorGroup>('all');
  const [showFields, setShowFields] = useState(false);
  const [installSource, setInstallSource] = useState<'template' | 'catalog' | 'browser'>();
  const [allowWrites, setAllowWrites] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [checks, setChecks] = useState<Record<string, { count: number; at: number }>>({});
  const checkGeneration = useRef(0);
  const [method, setMethod] = useState('all');
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [revision, setRevision] = useState(0);
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [env, setEnv] = useState(() => new Map<string, string>());

  useEffect(() => {
    const focusConnector = (rawId: string) => {
      const normalized = normalizeCapabilityId(rawId);
      const matched = CONNECTOR_STOREFRONT.find(
        (item) =>
          normalizeCapabilityId(item.id) === normalized ||
          (item.mcpCatalogId && normalizeCapabilityId(item.mcpCatalogId) === normalized)
      );
      setEnv(new Map());
      setInstallSource(undefined);
      setAllowWrites(false);
      setShowFields(false);
      setAcknowledged(false);
      setTab('discover');
      setGroup('all');
      setMethod('all');
      setQuery('');
      // A runtime-only card can resolve after the catalog finishes loading.
      setInspectedId(normalizeCapabilityId(matched?.id ?? normalized));
    };
    const pending = consumePendingConnectorInspect(profile);
    if (pending) focusConnector(pending);
    return subscribeConnectorInspect(focusConnector, profile);
  }, [profile]);
  const [busy, setBusy] = useState<ReadonlySet<string | symbol>>(() => new Set());
  const busyRef = useRef(new Set<string | symbol>());
  const [githubChallenge, setGithubChallenge] = useState<{
    code: string;
    request: AbortController;
  }>();
  const oauthRuns = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const runs = oauthRuns.current;
    return () => {
      for (const request of runs.values()) request.abort();
      runs.clear();
    };
  }, []);
  useEffect(() => {
    const runs = oauthRuns.current;
    return () => {
      if (inspectedId) runs.get(inspectedId)?.abort();
    };
  }, [inspectedId]);
  const [authorizing, setAuthorizing] = useState<ReadonlySet<string>>(() => new Set());
  const [feedback, setFeedback] = useState<
    Record<string, { error: boolean; text: string; test?: boolean }>
  >({});
  const updateFeedback = (
    id: string,
    item: { error: boolean; text: string; test?: boolean } | null
  ) => {
    setFeedback((current) => {
      if (item) return { ...current, [id]: item };
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  const setBusyFor = (id: string | symbol, active: boolean) => {
    if (active) busyRef.current.add(id);
    else busyRef.current.delete(id);
    setBusy(new Set(busyRef.current));
  };
  const [catalogLoadError, setCatalogLoadError] = useState(false);
  const component = useRpeComponent(() => setRevision((value) => value + 1));
  const [rpeStatus, setRpeStatus] = useState<RpeStatus | null>(null);
  const [rpeLoadError, setRpeLoadError] = useState(false);

  useEffect(() => {
    const reload = () => {
      checkGeneration.current++;
      setChecks({});
      setFeedback((current) =>
        Object.fromEntries(Object.entries(current).filter(([, item]) => !item.test))
      );
      setRevision((value) => value + 1);
    };
    const reloadMcp = (event: Event) => {
      const domains: unknown = (event as CustomEvent).detail;
      if (!Array.isArray(domains) || domains.includes('mcp')) reload();
    };
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, reload);
    window.addEventListener('oria-core:invalidated', reloadMcp);
    return () => {
      window.removeEventListener(CAPABILITIES_CHANGED_EVENT, reload);
      window.removeEventListener('oria-core:invalidated', reloadMcp);
    };
  }, []);

  useEffect(() => {
    let current = true;
    const api = window.electronAPI;
    void api?.rpeWorkflow?.getStatus().then(
      (status) => {
        if (!current) return;
        setRpeStatus(status);
        setRpeLoadError(false);
      },
      () => {
        if (!current) return;
        setRpeStatus(null);
        setRpeLoadError(true);
      }
    );
    void api?.oriaCore?.getHubMcpCatalog?.({ profile }).then(
      (result) => {
        if (!current) return;
        setCatalog(result);
        setCatalogLoadError(false);
      },
      () => {
        if (current) setCatalogLoadError(true);
      }
    );
    return () => {
      current = false;
    };
  }, [revision, profile]);

  const capabilities = useMemo(() => mergeCapabilities(catalog, locale), [catalog, locale]);
  const installedIds = useMemo(
    () =>
      new Set(
        capabilities
          .filter(({ tier, entry, server, managedBy }) =>
            managedBy === 'rpe-workflow'
              ? rpeStatus?.available
              : tier === 'bundled' || entry?.installed || Boolean(server)
          )
          .map(({ id }) => normalizeCapabilityId(id))
      ),
    [capabilities, rpeStatus?.available]
  );
  const inspected = capabilities.find(({ id }) => normalizeCapabilityId(id) === inspectedId);
  const superEntry = capabilities.find(isGoogleSuper);
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  const mcp = api?.oriaCore;
  const catalogInstallEntry = (item: Capability) => {
    if (!mcp?.installHubMcpEntry || !item.entry) return undefined;
    if (!item.template || !mcp.addHubMcpServer) return item.entry;
    const source = inspectedId === normalizeCapabilityId(item.id) ? installSource : undefined;
    const useTemplate = source ? source === 'template' : prefersTemplate(item.template, item.entry);
    return useTemplate ? undefined : item.entry;
  };
  const activeEntry =
    inspected && !installedIds.has(inspectedId ?? '') ? catalogInstallEntry(inspected) : undefined;
  const credentials = useConnectorCredentials(profile, reusableKeys(activeEntry), revision);
  // A saved client or token belongs to this profile. Never silently replace it
  // after a desktop update adds an alternative sign-in method.
  const signInProvider = mcp?.authMcpServer && activeEntry?.browserSignIn;
  const useSignIn =
    !!signInProvider &&
    (installSource === 'browser' || (!installSource && !credentials.saved.length));
  const loginOption =
    signInProvider ||
    (installSource === 'template' && mcp?.authMcpServer && inspected?.entry?.browserSignIn);
  const methods = new Set(
    capabilities
      .filter((i) => i.tier === 'mcp' && (i.entry || i.template))
      .map((i) => setupKind(i, i.entry))
  );
  const search = query.trim().toLowerCase();
  const visible = capabilities.filter((item) => {
    if (
      tab === 'discover' &&
      method !== 'all' &&
      (item.tier !== 'mcp' ||
        (!item.entry && !item.template) ||
        setupKind(item, item.entry) !== method)
    )
      return false;
    if (tab === 'discover' && !inGroup(item.id, group)) return false;
    if (tab === 'installed' && !installedIds.has(normalizeCapabilityId(item.id))) return false;
    return [
      item.id,
      item.name,
      integrations.get(item.id)?.aliases,
      item.id === 'obsidian' ? 'Markdown 资料库 文件夹 笔记' : undefined,
      item.zhDescription,
      item.enDescription,
      item.entry?.name,
      item.entry?.description,
    ].some((value) => value?.toLowerCase().includes(search));
  });
  const heroItems = HERO_SPOTLIGHT_IDS.flatMap((id) => {
    const item = capabilities.find((candidate) => candidate.id === id);
    return item ? [item] : [];
  });

  const inspect = (item: ConnectorStorefrontItem) => {
    setEnv(new Map());
    setInstallSource(undefined);
    setAllowWrites(false);
    setShowFields(false);
    setAcknowledged(false);
    setInspectedId(normalizeCapabilityId(item.id));
  };

  const unavailable = zh ? '此能力当前无法安装。' : 'Installation is currently unavailable.';
  async function perform(
    id: string,
    action: () => Promise<string | void>,
    change: 'mcp' | 'capabilities' | 'none' = 'mcp'
  ) {
    if (busyRef.current.has(id)) return;
    setBusyFor(id, true);
    updateFeedback(id, null);
    try {
      const message = await action();
      if (change !== 'none') notifyCapabilitiesChanged();
      if (change === 'mcp') {
        window.dispatchEvent(
          new CustomEvent('oria-core:invalidate', { detail: ['mcp', 'config'] })
        );
      }
      if (message) updateFeedback(id, { error: false, text: message });
    } catch (cause) {
      updateFeedback(id, { error: true, text: displayError(cause, locale) });
    } finally {
      setBusyFor(id, false);
    }
  }

  // A local fallback may share its ID with a catalog OAuth entry. Never let
  // latency or a failed refresh pick the fallback on the user's behalf.
  const catalogPending = !!mcp?.getHubMcpCatalog && (!catalog || catalogLoadError);
  const authorize = (id: string, name: string, installFirst?: () => Promise<void>) => {
    if (!mcp || busyRef.current.has(id)) return;
    const request = new AbortController();
    oauthRuns.current.set(id, request);
    setAuthorizing(new Set(oauthRuns.current.keys()));
    void perform(id, async () => {
      let flowId: string | undefined;
      let terminal = false;
      let installed = !installFirst;
      let cancellation: Promise<unknown> | undefined;
      const cancel = () => {
        if (flowId && !cancellation) {
          cancellation = api?.connectors
            ?.cancelMcpOAuthFlow?.(profile ? { flowId, profile } : flowId)
            .catch(() => {});
        }
        return cancellation;
      };
      const onAbort = () => {
        void cancel();
      };
      request.signal.addEventListener('abort', onAbort, { once: true });
      try {
        if (installFirst) {
          await installFirst();
          installed = true;
          notifyCapabilitiesChanged();
          window.dispatchEvent(
            new CustomEvent('oria-core:invalidate', { detail: ['mcp', 'config'] })
          );
        }
        if (request.signal.aborted) return;
        let failures = 0;
        let flow = await mcp.authMcpServer({ profile, name });
        flowId = flow.flowId;
        let opened = false;
        const maxPolls = name === 'github' ? 400 : 240;
        for (let poll = 0; poll <= maxPolls; poll++) {
          if (request.signal.aborted) return;
          if (flow.serverName && flow.serverName !== name)
            throw new Error('Invalid authorization target');
          terminal = flow.status === 'approved' || flow.status === 'error';
          if (flow.status === 'approved') {
            if (name === 'google-super' && inspected && isGoogleSuper(inspected))
              return zh
                ? '已授权 Composio。请在对话中继续连接 Google Super。'
                : 'Composio authorized. Continue in chat to connect Google Super.';
            return zh ? '已授权。' : 'Authorized.';
          }
          if (flow.status === 'error') {
            throw new Error(flow.error || 'Authorization failed');
          }
          if (poll === maxPolls) break;
          if (flow.userCode && !opened) {
            if (
              name !== 'github' ||
              flow.authorizationUrl !== 'https://github.com/login/device' ||
              !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(flow.userCode)
            )
              throw new Error('Invalid GitHub verification');
            setGithubChallenge({ code: flow.userCode, request });
            opened = true;
          } else if (flow.authorizationUrl && !opened) {
            const result = await api?.openExternalUrl?.(flow.authorizationUrl);
            if (!result?.ok && !request.signal.aborted) {
              throw new ConnectorInputError(
                zh ? '未能打开授权页面，请重试。' : 'Could not open the sign-in page. Try again.'
              );
            }
            opened = true;
          }
          await waitForPoll();
          if (!request.signal.aborted) {
            try {
              const next = await mcp.getMcpOAuthFlow({ profile, flowId: flow.flowId });
              if (next.flowId !== flowId) throw new Error('Invalid authorization flow');
              flow = next;
              failures = 0;
            } catch (error) {
              if (!request.signal.aborted && ++failures >= 3) throw error;
            }
          }
        }
        if (request.signal.aborted) return;
        throw new Error(zh ? '等待授权超时。' : 'Timed out waiting for authorization.');
      } catch (error) {
        if (request.signal.aborted) return;
        if (!installed) throw error;
        const reason = displayError(error, locale);
        throw new ConnectorInputError(
          zh
            ? `配置已保留，授权未完成。${reason} 可再次点击“授权”。`
            : `Setup saved. Authorization incomplete. ${reason} Select Authorize to retry.`
        );
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        if (name === 'github') setGithubChallenge(undefined);
        if (!terminal) await cancel();
        oauthRuns.current.delete(id);
        setAuthorizing(new Set(oauthRuns.current.keys()));
      }
    });
  };
  const canInstall = (item: Capability) =>
    Boolean((mcp?.installHubMcpEntry && item.entry) || (mcp?.addHubMcpServer && item.template));
  const needsConfig = (item: Capability) => {
    const entry = catalogInstallEntry(item);
    const { template } = item;
    if (item.confirmSetup || (item.id === 'obsidian' && api?.knowledgeSources)) return true;
    return entry
      ? entry.requiredEnv.length > 0 || entry.authType !== 'none'
      : Boolean(template?.requiredEnv.length);
  };

  const configFields = (item: Capability) => {
    const entry = catalogInstallEntry(item);
    if (useSignIn && entry === activeEntry) return [];
    const { template } = item;
    return entry
      ? entry.requiredEnv
          .filter(
            ({ name }) =>
              !(inspectedId === normalizeCapabilityId(item.id) && credentials.saved.includes(name))
          )
          .map(({ name, prompt, required }) => ({
            name,
            label: (zh && fieldNames.get(name)) || sanitizeBrandDisplayText(prompt || name, locale),
            required,
            secret: !publicFields.has(name),
            hint: fieldHints.get(name)?.[locale] ?? '',
          }))
      : (template?.requiredEnv ?? []).map(({ name, label, hint, secret }) => ({
          name,
          label: label[locale],
          required: true,
          secret,
          hint: hint[locale],
        }));
  };

  const install = (item: Capability, withAuthorization = false) => {
    if (catalogPending) return;
    const id = normalizeCapabilityId(item.id);
    const { template } = item;
    const entry = catalogInstallEntry(item);
    if (!entry && !template) return;
    if (needsConfig(item) && inspectedId !== id) {
      inspect(item);
      return;
    }
    if ((item.confirmSetup && !acknowledged) || (id === inspectedId && credentials.blocked)) return;
    const fields = configFields(item);
    const values = Object.fromEntries(
      fields.flatMap(({ name }) => {
        const value = env.get(name)?.trim();
        return value ? [[name, value]] : [];
      })
    );
    if (fields.some(({ name, required }) => required && !Object.hasOwn(values, name))) {
      updateFeedback(id, {
        error: true,
        text: zh ? '请填写所有必填项。' : 'Fill in all required fields.',
      });
      return;
    }
    const save = async () => {
      if (!entry && template) {
        if (!mcp?.addHubMcpServer) throw new ConnectorInputError(unavailable);
        const input = { profile, name: item.id };
        if (template.transport === 'stdio') {
          await mcp.addHubMcpServer({
            ...input,
            command: template.command,
            args: [...template.args],
            env: values,
          });
        } else {
          await mcp.addHubMcpServer({
            ...input,
            url: allowWrites && template.writeUrl ? template.writeUrl : template.url,
            auth: 'header',
            bearer_token: values[template.bearerTokenEnv],
          });
        }
        setEnv((current) => (current === env ? new Map() : current));
        return;
      }
      if (!entry || !mcp?.installHubMcpEntry) throw new ConnectorInputError(unavailable);
      const result = await mcp.installHubMcpEntry({
        profile,
        name: entry.name,
        env: values,
        ...(useSignIn && entry === activeEntry && { browserSignIn: true as const }),
      });
      if (!result.ok)
        throw new ConnectorInputError(
          zh
            ? '安装请求未被接受，请检查连接设置后重试。'
            : 'The installer rejected the request. Check the connector settings and try again.'
        );
      if (result.background) {
        if (!result.action)
          throw new ConnectorInputError(
            zh
              ? '无法确认安装进度，请查看已安装列表。'
              : 'Installation status is unavailable. Check the installed list.'
          );
        let complete = false;
        for (let poll = 0; poll < 120; poll++) {
          const status = await mcp.getHubActionStatus({ profile, name: result.action });
          if (!status.running) {
            if (status.exitCode !== 0)
              throw new ConnectorInputError(
                displayError(
                  status.lines.join(' '),
                  locale,
                  zh
                    ? '安装提前结束，请检查连接器所需的程序和设置。'
                    : 'Installation stopped early. Check the connector requirements and settings.'
                )
              );
            complete = true;
            break;
          }
          await waitForPoll();
        }
        if (!complete)
          throw new Error(zh ? '等待安装超时。' : 'Timed out waiting for installation.');
      }
      setEnv((current) => (current === env ? new Map() : current));
    };
    if (withAuthorization && entry && (entry.authType === 'oauth' || useSignIn))
      authorize(id, entry.name, save);
    else void perform(id, save);
  };

  const addCustom = async (input: CustomServerInput) => {
    if (isManagedBuiltinConnector(input.name)) {
      throw new ConnectorInputError(
        zh ? '请在插件页管理此连接器。' : 'Manage this connector in Plugins.'
      );
    }
    if (!mcp?.addHubMcpServer) throw new ConnectorInputError(unavailable);
    const id = normalizeCapabilityId(input.name);
    if (busyRef.current.has(id) || busyRef.current.has(CUSTOM_CONNECTOR_BUSY)) {
      throw new ConnectorInputError(
        zh ? '此连接器正在处理，请稍候。' : 'This connector is busy. Try again shortly.'
      );
    }
    setBusyFor(id, true);
    setBusyFor(CUSTOM_CONNECTOR_BUSY, true);
    try {
      await mcp.addHubMcpServer({ ...input, profile });
      notifyCapabilitiesChanged();
      window.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['mcp', 'config'] }));
    } finally {
      setBusyFor(id, false);
      setBusyFor(CUSTOM_CONNECTOR_BUSY, false);
    }
  };

  const bundledBadge = zh ? '已内置' : 'Bundled';
  const installedBadge = zh ? '✓ 已安装' : '✓ Installed';
  const rpeApi = window.electronAPI?.rpeWorkflow;
  const rpeStateLabel =
    !rpeApi || rpeLoadError || rpeStatus?.available === false
      ? zh
        ? '不可用'
        : 'Unavailable'
      : !rpeStatus
        ? zh
          ? '检测中…'
          : 'Checking…'
        : rpeStatus.enabled
          ? zh
            ? '已启用'
            : 'Enabled'
          : zh
            ? '已停用'
            : 'Disabled';
  const renderActions = (item: Capability, compact = false) => {
    const name = sanitizeBrandDisplayText(item.name, locale);
    const id = normalizeCapabilityId(item.id);
    if (item.managedBy === 'rpe-workflow') {
      return (
        <span className="text-xs text-text-400">
          {component.state?.notice ? (zh ? '有更新' : 'Update available') : rpeStateLabel}
        </span>
      );
    }
    if (item.tier === 'bundled')
      return <span className="text-xs text-text-400">{bundledBadge}</span>;
    if (installedIds.has(id)) {
      const status = item.server?.browserSignInUnavailable
        ? zh
          ? '登录不可用'
          : 'Sign-in unavailable'
        : installedBadge;
      return (
        <>
          <span className="text-xs text-text-400">
            {(item.server?.enabled ?? item.entry?.enabled) === false
              ? zh
                ? '已停用'
                : 'Disabled'
              : checks[id]
                ? checks[id].count > 0
                  ? zh
                    ? '工具已加载'
                    : 'Tools loaded'
                  : checks[id].count === 0
                    ? zh
                      ? '无工具'
                      : 'No tools'
                    : zh
                      ? '检查失败'
                      : 'Failed'
                : status}
          </span>
          <Button
            size="sm"
            variant="secondary"
            aria-label={zh ? `管理 ${name}` : `Manage ${name}`}
            onClick={() => inspect(item)}
          >
            {zh ? '管理' : 'Manage'}
          </Button>
        </>
      );
    }
    if (!canInstall(item)) return null;
    return (
      <Button
        size="sm"
        variant={compact ? 'secondary' : 'primary'}
        aria-label={zh ? `安装 ${name}` : `Install ${name}`}
        disabled={busy.has(id)}
        onClick={() => {
          if (catalogPending || needsConfig(item)) inspect(item);
          else install(item);
        }}
      >
        {busy.has(id) ? (
          zh ? (
            '安装中…'
          ) : (
            'Installing…'
          )
        ) : compact ? (
          <Plus size={16} aria-hidden="true" />
        ) : zh ? (
          '安装'
        ) : (
          'Install'
        )}
      </Button>
    );
  };

  const renderRows = (items: Capability[]) => (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
      {items.map((item) => (
        <div
          key={item.id}
          data-connector-card={item.id}
          className="flex min-w-0 items-center gap-2 rounded-xl px-3 hover:bg-control-hover/70"
        >
          <button
            type="button"
            onClick={() => inspect(item)}
            className="flex min-w-0 flex-1 items-center gap-3.5 py-3 text-left"
          >
            {resolveBrandIconKey(item.iconKey) ? (
              <ConnectorBrandIcon id={item.iconKey} size={36} />
            ) : (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border-hairline bg-control/60">
                <McpBrandIcon id={item.id} name={item.name} size={20} />
              </span>
            )}
            <span className="min-w-0">
              <span className="flex items-center gap-2">
                <span className="truncate text-[13.5px] font-medium text-text-100">
                  {sanitizeBrandDisplayText(item.name, locale)}
                </span>
                {item.tier === 'mcp' &&
                  !installedIds.has(normalizeCapabilityId(item.id)) &&
                  canInstall(item) && (
                    <span
                      className="shrink-0 text-[11px] text-text-300"
                      data-setup-kind={setupKind(item, item.entry)}
                    >
                      {setupLabels[setupKind(item, item.entry)][zh ? 0 : 1]}
                    </span>
                  )}
              </span>
              <span className="block truncate text-xs text-text-400">
                {sanitizeBrandDisplayText(zh ? item.zhDescription : item.enDescription, locale)}
              </span>
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-2">{renderActions(item, true)}</div>
        </div>
      ))}
    </div>
  );

  const preferSuper = !!(
    superEntry &&
    mcp?.authMcpServer &&
    !installSource &&
    !useSignIn &&
    !credentials.blocked &&
    !credentials.saved.length &&
    activeEntry &&
    oauthGuide(activeEntry.requiredEnv.map(({ name }) => name))?.google
  );
  const renderSuperOption = (item: Capability) =>
    superEntry &&
    !catalogPending && (
      <div
        className={
          preferSuper
            ? 'flex flex-col gap-2'
            : 'flex flex-col items-start gap-2 border-t border-border-subtle pt-3'
        }
      >
        <p className="text-xs leading-relaxed text-text-300">
          {zh
            ? 'Google Super 可跨服务读写，使用第三方 Composio 的个人账号和额度。'
            : 'Google Super works across services using your personal Composio account and quota.'}
        </p>
        <Button
          size={preferSuper ? 'md' : 'sm'}
          variant={preferSuper ? 'primary' : 'secondary'}
          disabled={busy.has(normalizeCapabilityId(item.id))}
          onClick={() => inspect(superEntry)}
        >
          {zh ? '查看 Google Super' : 'View Google Super'}
        </Button>
      </div>
    );

  const renderManagement = (item: Capability) => {
    const id = normalizeCapabilityId(item.id);
    const installed = installedIds.has(id);
    const disabled = busy.has(id);
    const guideKeys = item.entry?.requiredEnv.map((field) => field.name) ?? [];
    const guide = oauthGuide(guideKeys);
    const check = checks[id];
    const serverName = item.server?.name ?? item.entry?.name;
    const route = connectorRoute(item.server, item.entry, item.template);
    const enabled = item.server?.enabled ?? item.entry?.enabled;
    if (id === 'github' && githubChallenge && authorizing.has(id)) {
      return (
        <GitHubDevicePrompt
          code={githubChallenge.code}
          zh={zh}
          signal={githubChallenge.request.signal}
          cancel={() => githubChallenge.request.abort()}
        />
      );
    }
    if (item.managedBy === 'rpe-workflow') {
      return (
        <>
          <p className="text-sm text-text-400">
            {rpeStateLabel}
            {!component.state || component.state.problem === 'development'
              ? rpeStatus?.rpeHostVersion
                ? ` · v${rpeStatus.rpeHostVersion}`
                : ''
              : ''}
          </p>
          {rpeStatus?.capabilities?.contractReadiness
            ? (() => {
                const entries = Object.values(rpeStatus.capabilities.contractReadiness);
                const ready = entries.filter((value) => value.status === 'ready').length;
                const workbook = rpeStatus.capabilities.contractReadiness['xlsx.inspect'];
                return (
                  <p className="text-xs text-text-400">
                    {zh
                      ? `可用能力 ${ready} / ${entries.length}`
                      : `${ready} / ${entries.length} capabilities ready`}
                    {workbook && workbook.status !== 'ready'
                      ? workbook.reason === 'no_adapter'
                        ? zh
                          ? ' · 检查 Excel 工作簿需先绑定受信适配器。'
                          : ' · Bind a trusted adapter for Excel inspection.'
                        : zh
                          ? ' · 工作簿检查暂不可用，请重新验证适配器。'
                          : ' · Revalidate the workbook adapter.'
                      : null}
                  </p>
                );
              })()
            : null}
          {rpeStatus?.reason ? (
            <p className="text-xs text-text-400">{displayError(rpeStatus.reason, locale)}</p>
          ) : null}
          <div className="flex gap-2">
            {rpeStatus && rpeApi ? (
              <Button
                disabled={disabled}
                onClick={() =>
                  void perform(
                    id,
                    async () => {
                      setRpeStatus(await rpeApi.setEnabled({ enabled: !rpeStatus.enabled }));
                    },
                    'capabilities'
                  )
                }
              >
                {rpeStatus.enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
              </Button>
            ) : null}
            {rpeApi && (rpeLoadError || rpeStatus?.available === false) ? (
              <Button disabled={disabled} onClick={() => setRevision((value) => value + 1)}>
                {zh ? '重新检测' : 'Check again'}
              </Button>
            ) : null}
          </div>
          {component.state && (
            <RpeVersionPanel zh={zh} state={component.state} run={component.run} />
          )}
          {component.error && (
            <Button size="sm" variant="secondary" onClick={() => component.run({ type: 'state' })}>
              {zh ? '版本信息读取失败，重试' : 'Retry loading version details'}
            </Button>
          )}
        </>
      );
    }
    if (item.tier === 'bundled') return <p className="text-sm text-text-400">{bundledBadge}</p>;
    if (!installed) {
      if (catalogPending) {
        return catalogLoadError ? (
          <>
            <p role="alert" className="text-sm text-text-300">
              {zh
                ? '无法确认接入方式，请重新加载。'
                : 'Could not check connection options. Reload to retry.'}
            </p>
            <Button onClick={() => setRevision((value) => value + 1)}>
              {zh ? '重新加载' : 'Reload'}
            </Button>
          </>
        ) : (
          <p role="status" className="text-sm text-text-300">
            {zh ? '正在检查接入方式…' : 'Checking connection options…'}
          </p>
        );
      }
      const changeRoute = (source: 'template' | 'catalog' | 'browser') => {
        setEnv(new Map());
        setShowFields(false);
        updateFeedback(id, null);
        setAllowWrites(false);
        setInstallSource(source);
      };
      const entry = catalogInstallEntry(item);
      const browser = useSignIn || (entry?.authType === 'oauth' && !!mcp?.authMcpServer);
      const fields = configFields(item);
      const googleImport =
        !!entry &&
        guide?.google &&
        !credentials.blocked &&
        !credentials.partial &&
        fields.length > 0;
      if (googleImport && preferSuper) {
        return (
          <div className="flex flex-col items-start gap-2">
            <p className="text-xs leading-relaxed text-text-300">
              {zh
                ? '本版本的官方直连需要 Google 应用配置文件。已有文件可直接导入。'
                : 'Google direct access in this build requires a Google app file. Import one if you have it.'}
            </p>
            <Button variant="secondary" disabled={disabled} onClick={() => changeRoute('catalog')}>
              {zh ? '配置 Google 官方直连' : 'Set up Google direct access'}
            </Button>
          </div>
        );
      }
      const tokenTemplate =
        !entry && item.template?.transport === 'http' ? item.template : undefined;
      const dualRoute = !!(
        (item.template?.transport === 'http' ||
          (item.template && (guide?.google || item.id === 'feishu'))) &&
        item.entry &&
        mcp?.addHubMcpServer &&
        mcp.installHubMcpEntry
      );
      // A developer app is the last resort. Explain it before asking for its IDs.
      // Returning users can go straight to consent or fill just a missing field.
      const requiresApp =
        !googleImport &&
        !credentials.blocked &&
        !credentials.saved.length &&
        !installSource &&
        fields.length > 0 &&
        setupKind(item, item.entry) === 'app';
      if (requiresApp && !showFields) {
        const summaries =
          item.id === 'outlook' &&
          capabilities.find(
            (candidate) =>
              candidate.id === 'microsoft-365' &&
              candidate.entry &&
              (canInstall(candidate) || candidate.server)
          );
        return (
          <div className="flex flex-col gap-3">
            {summaries && (
              <>
                <p className="text-sm text-text-300">
                  {summaries.entry?.browserSignIn === 'microsoft'
                    ? zh
                      ? '只看收件箱和日程摘要？可直接登录 Microsoft 365。'
                      : 'Sign in to Microsoft 365 for inbox and calendar summaries.'
                    : zh
                      ? '只看收件箱和日程摘要？可使用 Microsoft 365 的 Graph 访问令牌。'
                      : 'For inbox and calendar summaries, Microsoft 365 accepts a Graph access token.'}
                </p>
                <Button variant="primary" onClick={() => inspect(summaries)}>
                  {zh ? '查看 Microsoft 365' : 'View Microsoft 365'}
                </Button>
              </>
            )}
            <p className="text-sm text-text-300">
              {zh
                ? '首次连接需要你或管理员提供已注册的应用。'
                : 'You or your administrator need a registered app to connect this service.'}
            </p>
            <Button variant="secondary" onClick={() => setShowFields(true)}>
              {zh ? '展开自建应用设置' : 'Set up a developer app'}
            </Button>
          </div>
        );
      }
      const needsInput =
        googleImport && !showFields && !googleClient.every((k) => env.get(k)?.trim());
      const locked = disabled || credentials.blocked || !!(item.confirmSetup && !acknowledged);
      return (
        <>
          {entry && (!useSignIn || credentials.blocked) && (
            <ConnectorGuide id={item.id} keys={guideKeys} zh={zh} credentials={credentials} />
          )}
          {googleImport && (
            <>
              <WorkspaceImport
                zh={zh}
                disabled={disabled}
                onDraft={(draft) => {
                  setEnv(draft);
                  updateFeedback(id, null);
                  setShowFields(false);
                }}
              />
              <button
                type="button"
                className="self-start text-xs text-accent"
                disabled={disabled}
                aria-expanded={showFields}
                onClick={() => setShowFields(!showFields)}
              >
                {showFields
                  ? zh
                    ? '收起应用凭据'
                    : 'Hide client credentials'
                  : zh
                    ? '手动填写应用凭据'
                    : 'Enter client credentials manually'}
              </button>
            </>
          )}
          {!entry && item.template ? (
            <p className="text-xs text-text-400">
              {item.template.setupHint[locale]}{' '}
              <SetupLink
                url={item.id === 'slack' ? 'https://api.slack.com/apps' : item.template.sourceUrl}
                zh={zh}
                text={
                  tokenTemplate && item.id === 'github'
                    ? zh
                      ? '在 GitHub 创建 Token'
                      : 'Create a token on GitHub'
                    : item.id === 'slack'
                      ? zh
                        ? '打开 Slack 应用管理'
                        : 'Open Slack apps'
                      : item.id === 'x'
                        ? zh
                          ? '打开 X 开发者控制台'
                          : 'Open X developer console'
                        : zh
                          ? '设置文档'
                          : 'Setup docs'
                }
              />
            </p>
          ) : null}
          {entry && item.id === 'feishu' && (
            <p className="text-xs text-text-300">
              {zh
                ? '使用中国大陆飞书账号授权搜索、列出和阅读云文档。请核对授权范围，部分组织需管理员批准。不会创建机器人。'
                : 'Use a mainland Feishu account to search, list and read cloud documents. Review permissions. Your organization may require approval. No bot is created.'}
            </p>
          )}
          {item.confirmSetup && (
            <label className="flex items-start gap-2 text-sm text-text-200">
              <input
                type="checkbox"
                checked={acknowledged}
                disabled={disabled}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              {item.id === 'blender'
                ? zh
                  ? '我了解本机代码执行风险，并允许下载和运行服务器。'
                  : 'I understand the local code execution risk and allow downloading and running the server.'
                : zh
                  ? '允许下载和运行此开发工具。'
                  : 'Allow downloading and running this developer tool.'}
            </label>
          )}
          {!credentials.blocked &&
            (!googleImport || showFields) &&
            fields.map(({ name, label, hint, required, secret }) => (
              <label key={name} className="flex flex-col gap-1 text-xs text-text-300">
                {label}
                {required ? ' *' : ''}
                <input
                  type={secret ? 'password' : 'text'}
                  data-sensitive={secret || undefined}
                  spellCheck={false}
                  autoComplete="off"
                  value={env.get(name) ?? ''}
                  disabled={disabled}
                  onChange={(event) => setEnv(new Map(env).set(name, event.target.value))}
                  className="rounded-md border border-border bg-control px-3 py-1.5 text-sm text-text-100"
                />
                {hint ? <span className="text-text-400">{hint}</span> : null}
              </label>
            ))}
          {tokenTemplate?.writeUrl && (
            <Toggle
              checked={allowWrites}
              disabled={disabled}
              onChange={setAllowWrites}
              label={zh ? '允许在 Token 权限内写入' : 'Allow writes within the token’s permissions'}
            />
          )}
          {canInstall(item) ? (
            <div className="flex flex-col gap-2">
              {item.id === 'figma' && browser && (
                <p className="text-xs text-text-300">
                  {zh
                    ? '需 Figma 接受 Oria 的应用注册。若平台拒绝，可在 Figma 桌面端启用本机 MCP。'
                    : 'Figma must accept Oria as a client. If declined, enable the local MCP server in Figma Desktop.'}
                </p>
              )}
              {useSignIn && !credentials.blocked ? (
                <p className="text-xs text-text-300">
                  {zh
                    ? signInProvider === 'github'
                      ? '在 GitHub 输入短码，只读访问公开仓库和个人资料。私有仓库请使用个人访问令牌。'
                      : signInProvider === 'x'
                        ? '登录 X 后仅申请读取帖子和用户资料的权限。调用可能计费，同一账号再次授权可能使其他伙伴的连接失效。'
                        : '将在浏览器中选择账号，仅为当前伙伴申请此服务的只读权限。'
                    : signInProvider === 'github'
                      ? 'Enter a code on GitHub for read-only access to public repositories and your profile. Use a personal token for private repositories.'
                      : signInProvider === 'x'
                        ? 'Read posts and user profiles. API fees may apply. Authorizing the same account again may disconnect another profile.'
                        : 'Choose an account in your browser. This profile requests read-only access to this service.'}
                </p>
              ) : (
                browser &&
                !isGoogleSuper(item) &&
                !credentials.blocked &&
                !needsInput && (
                  <p className="text-xs text-text-300">
                    {zh
                      ? '将添加到当前伙伴，并打开浏览器确认访问权限。'
                      : 'Adds to this profile and opens your browser to review access.'}
                  </p>
                )
              )}
              {!needsInput && (
                <Button variant="primary" disabled={locked} onClick={() => install(item, browser)}>
                  {disabled
                    ? zh
                      ? '正在连接…'
                      : 'Connecting…'
                    : useSignIn
                      ? (zh ? '使用 ' : 'Sign in with ') +
                        { google: 'Google', microsoft: 'Microsoft', github: 'GitHub', x: 'X' }[
                          signInProvider
                        ] +
                        (zh ? ' 登录' : '')
                      : browser
                        ? zh
                          ? isGoogleSuper(item)
                            ? '连接个人 Composio 账号'
                            : '连接并授权'
                          : isGoogleSuper(item)
                            ? 'Connect personal Composio account'
                            : 'Connect and authorize'
                        : tokenTemplate
                          ? zh
                            ? '保存连接'
                            : 'Save connection'
                          : zh
                            ? '安装'
                            : 'Install'}
                </Button>
              )}
              {browser && !needsInput && (
                <Button variant="ghost" disabled={locked} onClick={() => install(item)}>
                  {zh ? '仅安装' : 'Install only'}
                </Button>
              )}
            </div>
          ) : (
            <p className="text-sm text-text-400">{unavailable}</p>
          )}
          {loginOption && !disabled && !credentials.blocked && (
            <button
              type="button"
              className="self-start text-xs text-text-400 underline"
              onClick={() =>
                changeRoute(
                  useSignIn
                    ? item.template?.transport === 'http'
                      ? 'template'
                      : 'catalog'
                    : 'browser'
                )
              }
            >
              {useSignIn
                ? manualSignIn[loginOption][locale]
                : zh
                  ? '使用网页登录'
                  : 'Sign in with a browser'}
            </button>
          )}
          {dualRoute && !disabled && !useSignIn && (
            <button
              type="button"
              className="self-start text-xs text-text-400 underline"
              onClick={() => changeRoute(entry ? 'template' : 'catalog')}
            >
              {alternativeRoute(item.id, !!entry, !!guide?.google, !!guide, locale)}
            </button>
          )}
        </>
      );
    }
    const toggle = enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable';
    const signInUnavailable = item.server?.browserSignInUnavailable;
    return (
      <>
        <p className="text-sm text-text-400">
          {installedBadge} · {enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'}
        </p>
        {signInUnavailable && (
          <p role="status" className="text-sm text-text-300">
            {id === 'github' || id === 'x'
              ? zh
                ? '此版本未提供原登录应用。连接设置已保留。请恢复使用原应用的版本，或移除后改用令牌。移除会清除本机授权。'
                : 'Settings retained. Restore a build with the original sign-in app, or remove this connection to use a token. Removal clears the local grant.'
              : zh
                ? '当前版本无法使用原来的 Microsoft 登录应用。连接设置已保留。请使用支持原应用的 Oria 版本，或联系管理员恢复原配置。若要改用 Graph 访问令牌，请先移除连接器再重新安装。移除会清除本机保存的授权。'
                : 'This version cannot use the original Microsoft sign-in app. Your settings are saved. Use an Oria build with the original app or ask your administrator to restore it. To switch to a Graph access token, remove and reinstall the connector. Removal clears the saved local authorization.'}
          </p>
        )}
        {route === 'stdio' && guide?.google && (
          <p className="text-xs text-text-300">
            {zh
              ? '本机 Workspace 工具会在首次使用时提示登录。'
              : 'Sign in on first use of your local Workspace tools.'}
          </p>
        )}
        {authorizing.has(id) && (
          <p role="status" className="text-sm text-text-300">
            {zh ? '正在等待浏览器授权…' : 'Waiting for browser authorization…'}
          </p>
        )}
        {item.tier === 'mcp' && !signInUnavailable && (
          <p className="text-xs text-text-400">
            {check ? (
              <>
                {new Date(check.at).toLocaleTimeString()} ·{' '}
                {check.count < 0
                  ? zh
                    ? '检查失败'
                    : 'Check failed'
                  : check.count === 0
                    ? zh
                      ? '未发现工具'
                      : 'No tools found'
                    : zh
                      ? '工具已加载'
                      : 'Tools loaded'}
              </>
            ) : zh ? (
              '本次尚未测试连接'
            ) : (
              'Not tested this session'
            )}
            {integrations.get(item.id)?.packaged &&
              (zh
                ? ' · 测试仅验证本机工具加载，数据访问在调用时验证。'
                : ' · Verifies local tool discovery only. Access is checked at use.')}
          </p>
        )}
        {item.tier === 'mcp' && serverName && mcp ? (
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={disabled}
              onClick={() =>
                void perform(id, async () => {
                  const result = await mcp.setMcpServerEnabled({
                    profile,
                    name: serverName,
                    enabled: !enabled,
                  });
                  if (!result.ok)
                    throw new ConnectorInputError(
                      zh
                        ? '无法更改连接器状态，请稍后重试。'
                        : 'Could not change the connector status. Try again shortly.'
                    );
                })
              }
            >
              {toggle}
            </Button>
            <Button
              disabled={disabled || signInUnavailable}
              onClick={async () => {
                if (busyRef.current.has(id)) return;
                const generation = checkGeneration.current;
                setBusyFor(id, true);
                updateFeedback(id, null);
                let count = -1;
                try {
                  const result = await mcp.testMcpServer({ profile, name: serverName });
                  if (generation !== checkGeneration.current) return;
                  if (!result.ok) throw new Error(result.error || 'Connection test failed');
                  count = result.tools.length;
                  const message =
                    count === 0
                      ? zh
                        ? '服务已响应，但没有可用工具。'
                        : 'The server responded with no available tools.'
                      : isGoogleSuper(item)
                        ? zh
                          ? 'Composio 已响应。Google 授权状态需在对话中核实。'
                          : 'Composio responded. Check Google access in chat.'
                        : integrations.get(item.id)?.packaged
                          ? zh
                            ? '本机工具已加载 · ' + count + ' 个工具'
                            : 'Local tools loaded · ' + count
                          : zh
                            ? '连接成功 · ' + count + ' 个工具'
                            : 'Connection passed · ' + count + ' tools';
                  updateFeedback(id, { error: false, text: message, test: true });
                } catch (error) {
                  if (generation === checkGeneration.current)
                    updateFeedback(id, {
                      error: true,
                      text: displayError(error, locale),
                      test: true,
                    });
                } finally {
                  if (generation === checkGeneration.current)
                    setChecks((current) => ({ ...current, [id]: { count, at: Date.now() } }));
                  setBusyFor(id, false);
                }
              }}
            >
              {zh ? '测试连接' : 'Test connection'}
            </Button>
            {!signInUnavailable &&
            (route === 'oauth' || (route === 'http' && !item.entry && item.server?.url)) ? (
              <Button
                disabled={disabled || enabled === false}
                onClick={() => authorize(id, serverName)}
              >
                {zh ? '授权' : 'Authorize'}
              </Button>
            ) : null}
            {authorizing.has(id) ? (
              <Button onClick={() => oauthRuns.current.get(id)?.abort()}>
                {zh ? '取消授权' : 'Cancel authorization'}
              </Button>
            ) : null}
            {mcp.removeHubMcpServer ? (
              <Button
                disabled={disabled}
                onClick={() =>
                  void perform(id, async () => {
                    const result = await mcp.removeHubMcpServer({
                      profile,
                      name: serverName,
                    });
                    if (!result.ok)
                      throw new ConnectorInputError(
                        zh
                          ? '暂时无法移除此连接器，请重试。'
                          : 'Could not remove the connector. Try again.'
                      );
                  })
                }
              >
                {zh ? '移除' : 'Remove'}
              </Button>
            ) : null}
          </div>
        ) : null}
        {busy.has(id) ? (
          <p role="status" className="text-xs text-text-400">
            {zh ? '处理中…' : 'Working…'}
          </p>
        ) : null}
      </>
    );
  };

  const feedbackRow = (id: string) => {
    const item = feedback[id];
    if (!item) return null;
    const name =
      id === inspectedId
        ? undefined
        : capabilities.find((capability) => normalizeCapabilityId(capability.id) === id)?.name;
    return (
      <SettingsStateRow
        key={id}
        state={item.error ? 'error' : 'empty'}
        title={name ? sanitizeBrandDisplayText(name, locale) : item.text}
        description={name ? item.text : undefined}
      />
    );
  };

  return (
    <section data-connector-storefront className="flex flex-col gap-6">
      {profile ? (
        <p className="text-xs text-text-400">
          {zh ? `当前伙伴 · ${profile}` : `Current profile · ${profile}`}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={tab}
          onChange={(value) =>
            setTab(
              value === 'knowledge'
                ? 'knowledge'
                : value === 'search'
                  ? 'search'
                  : value === 'local'
                    ? 'local'
                    : value === 'installed'
                      ? 'installed'
                      : 'discover'
            )
          }
          options={[
            { value: 'discover', label: zh ? '发现' : 'Discover' },
            ...(api?.oriaCore?.listToolsets
              ? [{ value: 'search', label: zh ? '搜索服务' : 'Search tools' }]
              : []),
            ...(api?.knowledgeSources
              ? [{ value: 'knowledge', label: zh ? '资料库' : 'Libraries' }]
              : []),
            ...(api?.connectors?.discoverLocalSources
              ? [{ value: 'local', label: zh ? '本机连接' : 'On this device' }]
              : []),
            {
              value: 'installed',
              label: zh ? `已安装 (${installedIds.size})` : `Installed (${installedIds.size})`,
            },
          ]}
        />
        {tab !== 'search' && tab !== 'knowledge' && (
          <div className="flex flex-1 items-center justify-end gap-2 sm:max-w-md">
            <div className="relative flex-1">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-400"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={zh ? '搜索全部连接器与目录…' : 'Search all connectors…'}
                className="w-full rounded-full border border-border-subtle bg-control py-1.5 pl-8 pr-8 text-[13px] text-text-100 placeholder:text-text-500 outline-none focus:border-accent"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={zh ? '清除搜索' : 'Clear search'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-400 hover:text-text-100"
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
            <Button size="sm" variant="secondary" onClick={() => setCustomModalOpen(true)}>
              <Plus size={14} />
              {zh ? '添加' : 'Add'}
            </Button>
          </div>
        )}
      </div>
      {tab === 'knowledge' && api?.knowledgeSources && (
        <ExternalKnowledgeSources language={locale} profile={profile} />
      )}
      {tab === 'discover' && (
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={zh ? '按用途筛选' : 'Filter by purpose'}
        >
          <div className="w-36">
            <Select
              aria-label={zh ? '按接入方式筛选' : 'Filter by setup'}
              value={method}
              placeholder=""
              onChange={setMethod}
              options={[
                { value: 'all', label: zh ? '全部接入方式' : 'All setup methods' },
                ...(Object.keys(setupLabels) as SetupKind[])
                  .filter((key) => methods.has(key))
                  .map((key) => ({ value: key, label: setupLabels[key][zh ? 0 : 1] })),
              ]}
            />
          </div>
          {(Object.keys(connectorGroups) as ConnectorGroup[]).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={group === key}
              className={
                group === key
                  ? 'rounded-full bg-control-hover px-3 py-1.5 text-xs font-medium text-text-100'
                  : 'rounded-full px-3 py-1.5 text-xs text-text-400 hover:bg-control'
              }
              onClick={() => setGroup(key)}
            >
              {connectorGroups[key][zh ? 0 : 1]}
            </button>
          ))}
        </div>
      )}
      {tab === 'search' && <SearchConnections language={locale} profile={profile} />}
      {tab === 'discover' && method !== 'all' && (
        <p className="text-xs text-text-400">
          {zh
            ? '按首次接入要求筛选。当前伙伴已有的配置可在详情中确认。'
            : 'Based on first-time setup. Check details for saved profile settings.'}
        </p>
      )}
      {catalogLoadError && tab !== 'search' && tab !== 'knowledge' ? (
        <div className="flex items-center gap-2">
          <SettingsStateRow
            state="error"
            title={zh ? '部分能力状态加载失败。' : 'Some capability statuses could not be loaded.'}
          />
          <Button size="sm" onClick={() => setRevision((value) => value + 1)}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      {Object.keys(feedback)
        .filter((id) => id !== inspectedId)
        .map(feedbackRow)}
      {api?.connectors?.discoverLocalSources ? (
        <LocalConnections
          active={tab === 'local'}
          profile={profile}
          language={locale}
          search={search}
          services={capabilities
            .filter((item) => item.tier === 'mcp')
            .map((item) => ({
              id: item.id,
              name: item.name,
              iconKey: item.iconKey,
              installed: installedIds.has(normalizeCapabilityId(item.id)),
              enabled: item.server?.enabled ?? item.entry?.enabled,
              available:
                !!catalog &&
                !catalogLoadError &&
                (canInstall(item) || !!item.server || !!item.entry?.installed),
            }))}
          onInspect={(id) => {
            const item = capabilities.find((item) => item.id === id);
            if (item) inspect(item);
          }}
        />
      ) : null}
      {tab === 'local' && api?.cliAgentBot && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-xs text-text-400">
            {zh
              ? '可选委托只使用你指定的本机引擎。Oria 连接器可独立使用，授权不会随委托转移。'
              : 'Optional delegation uses your selected local engine. Connectors work independently. Authorizations stay separate.'}
          </p>
          <Button
            size="sm"
            aria-expanded={showEngines}
            onClick={() => setShowEngines(!showEngines)}
          >
            {zh ? '本机引擎与任务委托' : 'Local engines and delegation'}
          </Button>
          {showEngines && (
            <EnginesRoutingSettingsSection
              language={locale}
              profile={profile}
              view="engines-routing"
            />
          )}
        </div>
      )}
      {tab === 'discover' && group === 'all' && method === 'all' && !search ? (
        <FeaturedHeroBanner
          items={heroItems}
          language={locale}
          renderActions={renderActions}
          onInspect={inspect}
        />
      ) : null}
      {tab !== 'search' &&
        tab !== 'knowledge' &&
        tab !== 'local' &&
        TIERS.map((tier) => {
          const items = visible.filter((item) => item.tier === tier);
          if (!items.length) return null;
          if (tier === 'mcp' && tab === 'discover') {
            const rank = (item: Capability) =>
              installedIds.has(normalizeCapabilityId(item.id))
                ? -1
                : setupPriority[setupKind(item, item.entry)];
            items.sort((a, b) => rank(a) - rank(b));
          }
          const title =
            tier === 'mcp' && tab === 'installed'
              ? zh
                ? '已添加的 MCP 服务'
                : 'Added MCP services'
              : TIER_TITLES[tier][locale];
          return (
            <section
              key={tier}
              aria-label={title}
              data-capability-tier={tier}
              className="flex flex-col gap-2"
            >
              <h3 className="px-3 text-sm font-semibold text-text-100">{title}</h3>
              {tier === 'mcp' &&
              tab === 'discover' &&
              group === 'all' &&
              method === 'all' &&
              !search
                ? ([1, 2, 3, 4, 5] as const).map((shelf) => {
                    const shelfItems = items.filter((item) => item.shelf === shelf);
                    if (!shelfItems.length) return null;
                    const heading = CONNECTOR_STOREFRONT_SHELVES[shelf];
                    return (
                      <div key={shelf} data-storefront-shelf={shelf}>
                        <h4 className="px-3 text-xs font-medium text-text-400">
                          {zh ? heading.zhTitle : heading.enTitle}
                        </h4>
                        {renderRows(shelfItems)}
                      </div>
                    );
                  })
                : renderRows(items)}
            </section>
          );
        })}
      {tab !== 'search' && tab !== 'knowledge' && tab !== 'local' && !visible.length ? (
        <SettingsStateRow
          state="empty"
          title={zh ? '没有找到匹配的连接器' : 'No matching connectors found'}
        />
      ) : null}
      {customModalOpen ? (
        <CustomConnectorModal
          open
          onClose={() => setCustomModalOpen(false)}
          language={locale}
          onAdd={addCustom}
          busy={busy.has(CUSTOM_CONNECTOR_BUSY)}
        />
      ) : null}
      <ConnectorAuditLauncher
        key={inspectedId ?? ''}
        inspected={inspected}
        language={locale}
        onSaveResult={(id, error) =>
          updateFeedback(
            normalizeCapabilityId(id),
            error === null ? null : { error: true, text: error }
          )
        }
        onCloseInspected={() => {
          if (inspectedId) {
            oauthRuns.current.get(inspectedId)?.abort();
          }
          setInspectedId(null);
          setEnv(new Map());
        }}
        renderBody={(item) => (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-text-300">
              {sanitizeBrandDisplayText(
                (integrations.has(item.id) || (item.template && (zh || !catalogInstallEntry(item)))
                  ? undefined
                  : item.entry?.description) || (zh ? item.zhDescription : item.enDescription),
                locale
              )}
            </p>
            {['obsidian', 'webdav'].includes(item.id) && api?.knowledgeSources && (
              <div className="flex flex-col items-start gap-2">
                <p className="text-xs text-text-400">
                  {zh
                    ? '本地资料库可直接打开已挂载的 Markdown 文件夹，无需插件。需向智能体开放工具时可另行配置下方 MCP。'
                    : 'Open a mounted Markdown folder directly without a plugin. Configure MCP separately for agent tools.'}
                </p>
                <Button
                  size="sm"
                  onClick={() => {
                    setEnv(new Map());
                    setInspectedId(null);
                    setTab('knowledge');
                  }}
                >
                  {zh ? '连接本地资料库' : 'Connect local library'}
                </Button>
              </div>
            )}
            {isGoogleSuper(item) && <GoogleSuperGuide zh={zh} installed={!!item.server?.enabled} />}
            {preferSuper && googleWorkspaceServices.has(item.id) && renderSuperOption(item)}
            {renderManagement(item)}
            {inspectedId && feedbackRow(inspectedId)}
            {!preferSuper && googleWorkspaceServices.has(item.id) && renderSuperOption(item)}
            {!catalogPending &&
              item.tier === 'mcp' &&
              websiteForConnector(item.id, item.entry, item.template, item.server) && (
                <ConnectorBrowserOption
                  id={item.id}
                  zh={zh}
                  disabled={busy.has(normalizeCapabilityId(item.id))}
                />
              )}
          </div>
        )}
      />
    </section>
  );
}

function ConnectorAuditLauncher({
  inspected,
  language,
  onSaveResult,
  onCloseInspected,
  renderBody,
}: {
  inspected: Capability | undefined;
  language: Locale;
  onSaveResult: (id: string, error: string | null) => void;
  onCloseInspected: () => void;
  renderBody: (item: Capability) => ReactNode;
}) {
  const zh = language === 'zh';
  const profile = useContext(McpProfileContext);
  const [auditPreview, setAuditPreview] = useState<ConnectorInstallAuditPreview | null>(null);
  const [auditStatus, setAuditStatus] = useState<'verified' | 'partial' | 'failed'>('verified');
  const [auditError, setAuditError] = useState<string | undefined>(undefined);
  const [disabledTools, setDisabledTools] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  if (!inspected) return null;

  const openAudit = async () => {
    const api = window.electronAPI?.connectors;
    const rawTransport = inspected.server?.transport ?? inspected.entry?.transport ?? 'unknown';
    const transport: ConnectorInstallAuditPreview['transport'] =
      rawTransport === 'stdio' || rawTransport === 'http' || rawTransport === 'sse'
        ? rawTransport
        : 'unknown';
    const command = inspected.server?.command ?? undefined;
    const args = inspected.server?.args ?? [];
    const url = inspected.server?.url ?? undefined;
    const requiredEnvKeys = (inspected.entry?.requiredEnv ?? [])
      .map((field) => field.name)
      .filter((name) => Boolean(name));
    const server = inspected.server;
    const mcp = window.electronAPI?.oriaCore;
    let tools = (server?.tools ?? []).map((name) => ({ name }));
    const displayName = sanitizeBrandDisplayText(inspected.name, language);
    const hasExecutableTarget =
      (transport === 'stdio' && Boolean(command)) ||
      ((transport === 'http' || transport === 'sse') && Boolean(url));

    const staticPreview: ConnectorInstallAuditPreview = {
      connectorId: inspected.id,
      name: displayName,
      transport,
      commandOrUrl: command ? [command, ...args].join(' ') : url,
      requiredEnvKeys,
      declaredTools: [],
      warnings:
        transport === 'stdio'
          ? [zh ? '该扩展将在本地以 stdio 子进程运行' : 'Runs a local stdio child process']
          : [],
    };

    try {
      if (server && tools.length === 0 && mcp?.testMcpServer) {
        const result = await mcp.testMcpServer({ profile, name: server.name });
        if (!result.ok) throw new Error(result.error || 'Connection test failed');
        tools = result.tools;
      }
      const disabled =
        (await api?.getDisabledTools?.({ connectorId: server?.name ?? inspected.id, profile })) ??
        [];
      setDisabledTools([...disabled]);
      if (!hasExecutableTarget || !api?.previewInstall) {
        setAuditPreview(staticPreview);
        setAuditStatus('partial');
        setAuditError(undefined);
        return;
      }
      const envStub: Record<string, string> = {};
      for (const key of requiredEnvKeys) envStub[key] = '';
      const preview = await api.previewInstall({
        id: inspected.id,
        name: displayName,
        transport,
        ...(command ? { command, args } : {}),
        ...(url ? { url } : {}),
        ...(requiredEnvKeys.length > 0 ? { env: envStub } : {}),
        ...(tools.length > 0 ? { tools } : {}),
      });
      setAuditPreview(preview);
      setAuditStatus('verified');
      setAuditError(undefined);
    } catch (err) {
      setAuditPreview(staticPreview);
      setAuditStatus('failed');
      setAuditError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <Modal
        isOpen
        title={sanitizeBrandDisplayText(inspected.name, language)}
        placement="right"
        onClose={onCloseInspected}
        closeLabel={zh ? '关闭' : 'Close'}
      >
        <div className="flex flex-col gap-4">
          {renderBody(inspected)}
          {inspected.tier === 'mcp' && !isGoogleSuper(inspected) ? (
            <div className="border-t border-border-subtle pt-3">
              <Button variant="ghost" size="sm" onClick={() => void openAudit()}>
                {zh ? '权限审查与单工具裁剪' : 'Audit Permissions & Prune Tools'}
              </Button>
            </div>
          ) : null}
        </div>
      </Modal>
      <ConnectorInstallAuditModal
        open={Boolean(auditPreview)}
        preview={auditPreview}
        auditStatus={auditStatus}
        auditError={auditError}
        initialDisabledTools={disabledTools}
        language={language}
        busy={saving}
        onCancel={() => setAuditPreview(null)}
        onConfirm={async (nextDisabled) => {
          setSaving(true);
          try {
            const api = window.electronAPI?.connectors;
            if (!api?.setDisabledTools) {
              throw new Error(
                zh ? '无法保存工具权限。' : 'Saving tool permissions is unavailable.'
              );
            }
            await api.setDisabledTools(
              { connectorId: inspected.server?.name ?? inspected.id, profile },
              nextDisabled
            );
            setDisabledTools(nextDisabled);
            setAuditPreview(null);
            onSaveResult(inspected.id, null);
          } catch (cause) {
            setAuditPreview(null);
            onSaveResult(inspected.id, displayError(cause, language));
          } finally {
            setSaving(false);
          }
        }}
      />
    </>
  );
}
