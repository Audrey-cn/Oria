import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../src/index.css';
import { installBrowserRuntimeMock } from '../../../src/dev/browserRuntimeMock';
import { useComposerBridge } from '../../../src/modules/chat-shell/hooks/useComposerBridge';
import { DEFAULT_CONTEXT_CONTROLS } from '../../../src/modules/chat-shell/components/ChatShell.utils';
import type { AppSettings } from '../../../src/types';
import { SidebarActivityControl, SidebarContent } from '../../../src/widgets/codex-shell';
import { ToolsetsSettingsSection } from '../../../src/widgets/settings-shell';

// These retained components are no longer mounted by the Oria Core workbench.
// Keep their lifecycle checks explicit and separate from workbench integration.
installBrowserRuntimeMock();

function AdviserProbe() {
  const [sessionId, setSessionId] = useState('source');
  const [input, setInput] = useState('');
  const [sent, setSent] = useState(0);
  const [settled, setSettled] = useState(false);
  const bridge = useComposerBridge({
    language: 'en',
    input,
    setInput,
    sessionId,
    canUseAgent: true,
    agentStatusReason: '',
    currentWorkspaceRoot: '/browser-mock-workspace',
    contextControls: DEFAULT_CONTEXT_CONTROLS,
    recentFilePaths: [],
    modelPreferences: { intelligence: 'standard', speed: 'standard', thinking: 'auto' },
    modelProvider: 'mock',
    modelName: 'mock',
    sendMessage: async () => {
      setSent((count) => count + 1);
      return true;
    },
  });
  return (
    <div data-session={sessionId} data-sent={sent} data-settled={settled}>
      <input
        aria-label="Message"
        value={input}
        onChange={(event) => setInput(event.target.value)}
      />
      <button type="button" onClick={() => void bridge.send().then(() => setSettled(true))}>
        Send
      </button>
      <button type="button" onClick={() => setSessionId('fresh')}>
        New chat
      </button>
      <output>{bridge.pendingAdvisorySend?.status ?? 'none'}</output>
    </div>
  );
}

function ActivityProbe() {
  const ignore = () => undefined;
  return (
    <aside
      data-compatibility-activity
      className="flex h-screen flex-col bg-panel text-text-100"
      style={{ width: 276 }}
    >
      <SidebarActivityControl language="en" needsAttention shortcutLabel="Activity" />
      <SidebarContent
        sessions={[]}
        projects={[]}
        currentSessionId=""
        settings={{ language: 'en' } as AppSettings}
        automations={[
          {
            id: 'nightly',
            threadId: 'nightly-chat',
            name: 'Nightly verification',
            schedule: 'Every day',
            status: 'running',
          },
          {
            id: 'release',
            threadId: 'release-chat',
            name: 'Release approval needed',
            schedule: 'Manual',
            status: 'error',
          },
        ]}
        onSelect={ignore}
        onNew={ignore}
        onContextMenu={ignore}
        onProjectContextMenu={ignore}
        onSelectProject={ignore}
        onCreateProject={ignore}
      />
    </aside>
  );
}

const root = createRoot(document.getElementById('root')!);
if (location.search === '?toolsets') {
  const api = window.electronAPI.oriaCore;
  api.listToolsets = async () => [
    {
      name: 'browser',
      label: '浏览器工具',
      description: '浏览网页',
      platform: 'cli',
      platformLabel: '命令行',
      enabled: true,
      available: true,
      configured: true,
      tools: ['browser'],
    },
    {
      name: 'files',
      label: '文件工具',
      description: '访问项目文件',
      platform: 'cli',
      platformLabel: '命令行',
      enabled: false,
      available: true,
      configured: true,
      tools: ['read_file'],
    },
  ];
  api.getToolsetConfig = async ({ name }) => ({
    name,
    label: '浏览器工具',
    description: '浏览网页',
    hasCategory: true,
    providers: [
      {
        name: 'fixture',
        isActive: true,
        badge: '',
        tag: '',
        envVars: [],
        postSetup: null,
        requiresNousAuth: false,
        status: 'configured',
        webBackend: null,
        capabilities: [],
      },
    ],
    activeProvider: 'fixture',
    activeSearchBackend: null,
    activeExtractBackend: null,
  });
  api.getToolsetModels = async ({ name }) => ({
    name,
    hasModels: true,
    provider: 'fixture',
    plugin: name,
    models: [{ id: 'fixture-pro', display: 'Fixture Pro', speed: '', strengths: '', price: '' }],
    current: 'fixture-pro',
    default: 'fixture-pro',
  });
  root.render(<ToolsetsSettingsSection language="zh" />);
} else if (location.search === '?activity') {
  root.render(<ActivityProbe />);
} else if (location.search === '?adviser') {
  root.render(<AdviserProbe />);
} else {
  throw new Error('Select a compatibility probe');
}
