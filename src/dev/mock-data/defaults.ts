/**
 * Browser runtime mock — default data factories.
 * Dev-only module; not included in production builds.
 */

import type {
  AutomationItem,
  BrowserRuntimeState,
  InstalledSkillRecord,
  MarketplacePluginItem,
  MarketplaceSourceItem,
  PluginItem,
  SkillMarketplaceItem,
} from './state';
import { MOCK_WORKSPACE, now } from './state';

export function defaultModelSettings(): Record<string, unknown> {
  return {
    modelProvider: 'ollama',
    modelName: 'deepseek-r1',
    providers: defaultProviders(),
  };
}
export function defaultProviders(): BrowserRuntimeState['providers'] {
  const updatedAt = now();
  return {
    ollama: {
      providerId: 'ollama',
      providerType: 'ollama',
      displayName: 'Ollama',
      baseUrl: 'http://localhost:11434',
      apiKeyConfigured: false,
      updatedAt,
      models: [
        {
          id: 'deepseek-r1',
          name: 'DeepSeek R1',
          capabilities: { nativeThinking: true, source: 'heuristic' },
        },
        { id: 'qwen2.5', name: 'Qwen 2.5' },
      ],
    },
    deepseek: {
      providerId: 'deepseek',
      providerType: 'deepseek',
      displayName: 'DeepSeek',
      apiKeyConfigured: true,
      updatedAt,
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          capabilities: { nativeThinking: true, source: 'heuristic' },
        },
      ],
    },
  };
}

export function defaultAutomations(): AutomationItem[] {
  const createdAt = now();
  return [
    {
      id: 'mock-automation-health',
      name: 'Preview health check',
      description: 'Runs a simulated project status check.',
      command: 'npm run typecheck',
      enabled: true,
      schedule: 'manual',
      createdAt,
      updatedAt: createdAt,
      status: 'success',
      lastRunAt: createdAt,
      lastOutput: 'Browser test runtime: typecheck completed.',
      runHistory: [
        {
          id: 'mock-run-health',
          startedAt: createdAt,
          finishedAt: createdAt,
          status: 'success',
          output: 'Browser test runtime: typecheck completed.',
        },
      ],
    },
  ];
}

export function defaultPlugins(): PluginItem[] {
  const updatedAt = now();
  return [
    {
      id: 'preview-files',
      name: 'Preview Files',
      description: 'Mock filesystem tools for browser testing.',
      source: 'bundled-reference',
      enabled: true,
      status: 'available',
      version: '0.1.0',
      updatedAt,
      manifest: {
        name: 'Preview Files',
        version: '0.1.0',
        permissions: ['filesystem:read', 'filesystem:write'],
        tools: ['read_file', 'write_file'],
        skills: [
          {
            name: 'preview-files',
            description: 'Browser preview filesystem skill.',
          },
        ],
      },
    },
  ];
}

export function defaultMarketplacePlugins(): Omit<MarketplacePluginItem, 'installed'>[] {
  return [
    {
      id: 'browser',
      name: 'Browser',
      description:
        'Control the in-app browser with Oria for local pages, clicks, typing, and screenshots.',
      category: 'browser',
      version: '26.527.31326',
      author: 'OpenAI',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 0,
      rating: 0,
      tags: ['codex', 'openai', 'browser', 'in-app-browser'],
    },
    {
      id: 'chrome',
      name: 'Chrome',
      description:
        'Control Chrome with Oria for authenticated pages, tabs, cookies, and extensions.',
      category: 'browser',
      version: '26.527.31326',
      author: 'OpenAI',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 0,
      rating: 0,
      tags: ['codex', 'openai', 'chrome', 'browser'],
    },
    {
      id: 'computer-use',
      name: 'Computer Use',
      description:
        'Control Mac apps from Oria through accessibility, clicks, typing, and screenshots.',
      category: 'automation',
      version: '1.0.799',
      author: 'OpenAI',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 0,
      rating: 0,
      tags: ['codex', 'openai', 'desktop', 'automation', 'accessibility'],
    },
    {
      id: 'latex',
      name: 'LaTeX',
      description:
        'Compile LaTeX with bundled Tectonic first, then TeX Live or MacTeX when needed.',
      category: 'productivity',
      version: '0.2.2',
      author: 'OpenAI',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 0,
      rating: 0,
      tags: ['codex', 'openai', 'latex', 'pdf', 'research'],
    },
    {
      id: 'playwright-browser',
      name: 'Playwright Browser',
      description:
        'Automate browser interactions with Playwright — navigation, screenshots, form fills, and testing.',
      category: 'browser',
      version: '1.2.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 12480,
      rating: 4.7,
      tags: ['browser', 'testing', 'automation'],
    },
    {
      id: 'chrome-devtools',
      name: 'Chrome DevTools',
      description:
        'Inspect console logs, network requests, storage, and performance traces from Chromium targets.',
      category: 'browser',
      version: '1.0.0',
      author: 'OpenAI',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 11420,
      rating: 4.7,
      tags: ['chrome', 'devtools', 'debugging', 'browser'],
    },
    {
      id: 'puppeteer-scraper',
      name: 'Puppeteer Scraper',
      description:
        'Scrape and extract structured data from web pages using headless Chrome via Puppeteer.',
      category: 'browser',
      version: '1.0.2',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 7890,
      rating: 4.4,
      tags: ['browser', 'scraping', 'data'],
    },
    {
      id: 'github-automation',
      name: 'GitHub Automation',
      description:
        'Create PRs, manage issues, review code, and automate GitHub workflows from the agent.',
      category: 'automation',
      version: '1.1.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 13850,
      rating: 4.9,
      tags: ['github', 'automation', 'ci'],
    },
    {
      id: 'terminal-plus',
      name: 'Terminal Plus',
      description:
        'Enhanced terminal sessions with split panes, persistence, and smart command suggestions.',
      category: 'terminal',
      version: '2.0.3',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 15620,
      rating: 4.8,
      tags: ['terminal', 'shell', 'productivity'],
    },
    {
      id: 'vscode-editor',
      name: 'VS Code Editor',
      description: 'Open files, run tasks, and manage editor workflows from the agent.',
      category: 'editor',
      version: '0.9.1',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL',
      downloads: 8930,
      rating: 4.5,
      tags: ['editor', 'vscode', 'ide'],
    },
    {
      id: 'eslint-quality',
      name: 'ESLint Quality',
      description:
        'Run ESLint checks, auto-fix issues, and enforce code quality rules across your workspace.',
      category: 'code-quality',
      version: '1.5.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 10240,
      rating: 4.6,
      tags: ['lint', 'quality', 'eslint'],
    },
    {
      id: 'jest-runner',
      name: 'Jest Runner',
      description:
        'Run Jest tests, view coverage reports, and get intelligent test suggestions from the agent.',
      category: 'code-quality',
      version: '1.3.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 9120,
      rating: 4.5,
      tags: ['testing', 'jest', 'quality'],
    },
    {
      id: 'data-query',
      name: 'Data Query',
      description:
        'Query and visualize data from SQLite, PostgreSQL, and CSV files directly in the agent.',
      category: 'data',
      version: '0.7.2',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_USE',
      downloads: 5670,
      rating: 4.3,
      tags: ['data', 'sql', 'database'],
    },
    {
      id: 'csv-toolkit',
      name: 'CSV Toolkit',
      description:
        'Parse, transform, and analyze CSV files with filtering, aggregation, and chart generation.',
      category: 'data',
      version: '1.1.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 4780,
      rating: 4.2,
      tags: ['csv', 'data', 'analysis'],
    },
    {
      id: 'postgres-console',
      name: 'Postgres Console',
      description:
        'Explore schemas, run safe read queries, and prepare migrations for PostgreSQL projects.',
      category: 'data',
      version: '0.8.0',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_USE',
      downloads: 5120,
      rating: 4.5,
      tags: ['postgres', 'database', 'sql'],
    },
    {
      id: 'docker-manager',
      name: 'Docker Manager',
      description: 'Manage Docker containers, images, and compose stacks directly from the agent.',
      category: 'automation',
      version: '0.8.1',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_INSTALL',
      downloads: 6340,
      rating: 4.3,
      tags: ['docker', 'containers', 'devops'],
    },
    {
      id: 'openapi-client',
      name: 'OpenAPI Client',
      description: 'Import OpenAPI specs, inspect endpoints, and generate typed request examples.',
      category: 'automation',
      version: '1.0.1',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 6840,
      rating: 4.4,
      tags: ['openapi', 'api', 'http'],
    },
    {
      id: 'mcp-inspector',
      name: 'MCP Inspector',
      description:
        'Inspect MCP servers, list tools, validate schemas, and test tool calls from Oria.',
      category: 'automation',
      version: '0.6.0',
      author: 'Community',
      installation: 'AVAILABLE',
      authentication: 'NONE',
      downloads: 4260,
      rating: 4.5,
      tags: ['mcp', 'tools', 'inspection'],
    },
    {
      id: 'slack-bridge',
      name: 'Slack Bridge',
      description:
        'Send messages, read channels, and interact with Slack workspaces from the agent.',
      category: 'communication',
      version: '0.4.1',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_USE',
      downloads: 3210,
      rating: 4.1,
      tags: ['slack', 'communication', 'messaging'],
    },
    {
      id: 'notion-sync',
      name: 'Notion Sync',
      description:
        'Sync workspace notes, tasks, and documentation with Notion pages and databases.',
      category: 'productivity',
      version: '0.6.0',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_INSTALL',
      downloads: 4560,
      rating: 4.2,
      tags: ['notion', 'productivity', 'sync'],
    },
    {
      id: 'linear-issues',
      name: 'Linear Issues',
      description: 'Read, triage, and update Linear issues while planning implementation work.',
      category: 'productivity',
      version: '0.5.0',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_INSTALL',
      downloads: 3820,
      rating: 4.4,
      tags: ['linear', 'issues', 'planning'],
    },
    {
      id: 'google-drive',
      name: 'Google Drive',
      description:
        'Search Drive files, attach documents to chats, and keep project references available.',
      category: 'productivity',
      version: '0.9.0',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_INSTALL',
      downloads: 7340,
      rating: 4.3,
      tags: ['google', 'drive', 'documents'],
    },
    {
      id: 'sentry-errors',
      name: 'Sentry Errors',
      description:
        'Pull recent Sentry issues, summarize stack traces, and link failures back to code.',
      category: 'code-quality',
      version: '0.4.2',
      author: 'Community',
      installation: 'ON_REQUEST',
      authentication: 'ON_INSTALL',
      downloads: 2980,
      rating: 4.2,
      tags: ['sentry', 'errors', 'debugging'],
    },
  ];
}

export function defaultMarketplaceSources(): MarketplaceSourceItem[] {
  return [];
}

export function mockMarketplaceManifestForEntry(entry: Omit<MarketplacePluginItem, 'installed'>) {
  const toolBase = entry.id.replace(/-/g, '_');
  const categoryTools: Record<string, string[]> = {
    browser: [`${toolBase}.open`, `${toolBase}.screenshot`],
    editor: [`${toolBase}.open_file`, `${toolBase}.search_workspace`],
    terminal: [`${toolBase}.run`, `${toolBase}.inspect_session`],
    'code-quality': [`${toolBase}.check`, `${toolBase}.fix`],
    data: [`${toolBase}.query`, `${toolBase}.export`],
    automation: [`${toolBase}.run`, `${toolBase}.schedule`],
    communication: [`${toolBase}.send`, `${toolBase}.summarize`],
    productivity: [`${toolBase}.sync`, `${toolBase}.search`],
  };

  return {
    name: entry.name,
    version: entry.version,
    permissions: entry.tags,
    tools: categoryTools[entry.category] ?? [`${toolBase}.run`],
    skills: [
      {
        name: entry.id,
        description: `${entry.name} workflow skill.`,
      },
    ],
  };
}

export function defaultSkills() {
  return [
    {
      id: 'preview-files',
      name: 'Preview Files',
      description: 'Preview and inspect files in the workspace with syntax highlighting.',
      filePath: `${MOCK_WORKSPACE}\\skills\\preview-files\\SKILL.md`,
      enabled: true,
      tags: ['filesystem', 'preview'],
      contentLength: 186,
    },
    {
      id: 'plugin-authoring',
      name: 'Plugin Authoring',
      description: 'Guidelines and templates for creating custom Oria plugins.',
      filePath: `${MOCK_WORKSPACE}\\skills\\plugin-authoring\\SKILL.md`,
      enabled: true,
      tags: ['plugins', 'codex'],
      contentLength: 224,
    },
  ];
}

export function defaultSkillMarketplace(): SkillMarketplaceItem[] {
  return [
    {
      id: 'baidu-search',
      slug: 'baidu-search',
      name: 'Baidu web search',
      description: '使用百度AI搜索引擎进行网络搜索，适用于实时信息、文档资料或研究课题。',
      category: 'search',
      source: 'clawhub',
      author: 'ide-rea',
      version: '1.1.4',
      downloads: 100231,
      installs: 939,
      stars: 226,
      score: 100000,
      requiresApiKey: true,
      iconUrl: null,
      homepage: 'https://api.skillhub.cn/ide-rea/baidu-search',
      updatedAt: now(),
      installed: false,
    },
    {
      id: 'github',
      slug: 'github',
      name: 'Github',
      description: '使用 gh CLI 管理议题、PR、CI 运行和高级查询。',
      category: 'development',
      source: 'clawhub',
      author: 'ClawHub',
      version: '1.0.0',
      downloads: 314000,
      installs: 633,
      stars: 633,
      score: 98000,
      requiresApiKey: true,
      iconUrl: null,
      updatedAt: now(),
      installed: false,
    },
    {
      id: 'weather',
      slug: 'weather',
      name: 'Weather',
      description: '获取当前天气和预报，无需 API Key。',
      category: 'productivity',
      source: 'clawhub',
      author: 'ClawHub',
      version: '1.0.0',
      downloads: 221000,
      installs: 425,
      stars: 425,
      score: 93000,
      requiresApiKey: false,
      iconUrl: null,
      updatedAt: now(),
      installed: false,
    },
    {
      id: 'tencent-docs',
      slug: 'tencent-docs',
      name: '腾讯文档 TENCENT DOCS',
      description:
        '创建、读取、编辑、搜索和管理腾讯文档，覆盖文档、表格、幻灯片、知识库和文件导入导出。',
      category: 'productivity',
      source: 'community',
      author: '腾讯文档',
      version: '1.0.35',
      downloads: 69774,
      installs: 8107,
      stars: 100,
      score: 94000,
      requiresApiKey: true,
      iconUrl: null,
      updatedAt: now(),
      installed: false,
    },
    {
      id: 'word-docx',
      slug: 'word-docx',
      name: 'Word / DOCX',
      description:
        '创建、检查和编辑 Microsoft Word 文档及 DOCX 文件，支持样式、编号、表格和修订记录。',
      category: 'content',
      source: 'clawhub',
      author: 'ClawHub',
      version: '1.0.0',
      downloads: 133000,
      installs: 395,
      stars: 395,
      score: 88000,
      requiresApiKey: false,
      iconUrl: null,
      updatedAt: now(),
      installed: false,
    },
  ];
}

export function installedSkillEntry(record: InstalledSkillRecord) {
  return {
    id: record.slug,
    name: record.name,
    description: `Installed skill from ${record.source}. Provides reusable workflow capabilities.`,
    filePath: `${MOCK_WORKSPACE}\\skills\\${record.slug}\\SKILL.md`,
    enabled: true,
    tags: [record.source, record.sourceId],
    contentLength: 240,
  };
}

export function skillsForState(state: BrowserRuntimeState) {
  const defaultIds = new Set(defaultSkills().map((skill) => skill.id));
  return [
    ...defaultSkills(),
    ...state.installedSkillRecords
      .filter((record) => !defaultIds.has(record.slug))
      .map(installedSkillEntry),
  ];
}

export function defaultFiles(): Record<string, string> {
  return {
    [`${MOCK_WORKSPACE}\\README.md`]:
      '# Oria browser test workspace\n\nThis file is served by the browser test runtime.\n',
    [`${MOCK_WORKSPACE}\\src\\app.ts`]: "export const runtime = 'browser-test';\n",
    [`${MOCK_WORKSPACE}\\docs\\notes.md`]:
      '## Preview notes\n\nUse this workspace to verify UI flows without touching local files.\n',
  };
}
