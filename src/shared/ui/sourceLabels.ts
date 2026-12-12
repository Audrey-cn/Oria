type SourceLabelKey =
  | 'newcc-native'
  | 'fallback'
  | 'browser-preview'
  | 'web-search'
  | 'code-search'
  | 'file-read'
  | 'terminal'
  | 'mcp-tool';

export const sourceLabels = {
  'newcc-native': {
    key: 'sourceNewccNative',
    className: 'border-transparent bg-control text-text-500',
  },
  fallback: { key: 'sourceFallback', className: 'border-transparent bg-warning/10 text-warning' },
  'browser-preview': {
    key: 'sourcePreview',
    className: 'border-transparent bg-accent/10 text-accent',
  },
  'web-search': {
    key: 'sourceWebSearch',
    className: 'border-transparent bg-blue-400/10 text-blue-400',
  },
  'code-search': {
    key: 'sourceCodeSearch',
    className: 'border-transparent bg-purple-400/10 text-purple-400',
  },
  'file-read': {
    key: 'sourceFileRead',
    className: 'border-transparent bg-emerald-400/10 text-emerald-400',
  },
  terminal: {
    key: 'sourceTerminal',
    className: 'border-transparent bg-amber-400/10 text-amber-400',
  },
  'mcp-tool': {
    key: 'sourceMcpTool',
    className: 'border-transparent bg-cyan-400/10 text-cyan-400',
  },
} as const satisfies Record<SourceLabelKey, { key: string; className: string }>;
