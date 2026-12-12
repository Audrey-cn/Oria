export type AttentionState = 'quiet' | 'briefing' | 'working' | 'review' | 'intervention';

export interface AttentionStateInfo {
  state: AttentionState;
  autoOpenProgress: boolean;
  collapseTools: boolean;
  showActivityIndicator: boolean;
  showStatusInSubtitle: boolean;
  pulseProgressButton: boolean;
  highlightErrors: boolean;
  label: string;
  labelZh: string;
}

const STATE_CONFIG: Record<AttentionState, Omit<AttentionStateInfo, 'state'>> = {
  quiet: {
    autoOpenProgress: false,
    collapseTools: true,
    showActivityIndicator: false,
    showStatusInSubtitle: false,
    pulseProgressButton: false,
    highlightErrors: false,
    label: 'Idle',
    labelZh: '空闲',
  },
  briefing: {
    autoOpenProgress: true,
    collapseTools: true,
    showActivityIndicator: true,
    showStatusInSubtitle: true,
    pulseProgressButton: true,
    highlightErrors: false,
    label: 'Analyzing',
    labelZh: '分析中',
  },
  working: {
    autoOpenProgress: true,
    collapseTools: false,
    showActivityIndicator: true,
    showStatusInSubtitle: true,
    pulseProgressButton: false,
    highlightErrors: false,
    label: 'Working',
    labelZh: '执行中',
  },
  review: {
    autoOpenProgress: true,
    collapseTools: false,
    showActivityIndicator: true,
    showStatusInSubtitle: true,
    pulseProgressButton: false,
    highlightErrors: false,
    label: 'Review',
    labelZh: '待审查',
  },
  intervention: {
    autoOpenProgress: true,
    collapseTools: false,
    showActivityIndicator: true,
    showStatusInSubtitle: true,
    pulseProgressButton: true,
    highlightErrors: true,
    label: 'Needs input',
    labelZh: '需确认',
  },
};

export function getAttentionStateInfo(state: AttentionState): AttentionStateInfo {
  return { state, ...STATE_CONFIG[state] };
}

export interface DeriveAttentionStateParams {
  runStatus: string;
  isResponding: boolean;
  hasRunningTools: boolean;
  hasChanges: boolean;
  hasErrors: boolean;
  hasPendingApproval: boolean;
}

export function deriveAttentionState(params: DeriveAttentionStateParams): AttentionState {
  if (params.hasPendingApproval) return 'intervention';
  if (params.hasErrors) return 'intervention';
  if (params.hasChanges && params.runStatus === 'idle') return 'review';
  if (params.hasRunningTools || params.runStatus === 'running') return 'working';
  if (params.isResponding) return 'briefing';
  return 'quiet';
}

export type AttentionTransition =
  | 'quiet→briefing'
  | 'briefing→working'
  | 'working→review'
  | 'working→quiet'
  | 'review→quiet'
  | 'review→working'
  | 'intervention→working'
  | 'intervention→quiet'
  | 'any→intervention';

export function getAttentionTransition(
  prev: AttentionState,
  next: AttentionState
): AttentionTransition | null {
  if (prev === next) return null;
  if (next === 'intervention') return 'any→intervention';
  const key = `${prev}→${next}`;
  const valid: Record<string, AttentionTransition> = {
    'quiet→briefing': 'quiet→briefing',
    'briefing→working': 'briefing→working',
    'working→review': 'working→review',
    'working→quiet': 'working→quiet',
    'review→quiet': 'review→quiet',
    'review→working': 'review→working',
    'intervention→working': 'intervention→working',
    'intervention→quiet': 'intervention→quiet',
  };
  return valid[key] ?? null;
}

export interface AttentionTransitionEffect {
  openProgressPopover: boolean;
  closeProgressPopover: boolean;
  autoOpenPanel: 'right' | 'bottom' | null;
  autoOpenPanelView: string | null;
  flashStatusBadge: boolean;
}

const TRANSITION_EFFECTS: Record<AttentionTransition, AttentionTransitionEffect> = {
  'quiet→briefing': {
    openProgressPopover: true,
    closeProgressPopover: false,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: true,
  },
  'briefing→working': {
    openProgressPopover: false,
    closeProgressPopover: false,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'working→review': {
    openProgressPopover: true,
    closeProgressPopover: false,
    autoOpenPanel: 'right',
    autoOpenPanelView: 'changes',
    flashStatusBadge: true,
  },
  'working→quiet': {
    openProgressPopover: false,
    closeProgressPopover: true,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'review→quiet': {
    openProgressPopover: false,
    closeProgressPopover: true,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'review→working': {
    openProgressPopover: false,
    closeProgressPopover: false,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'intervention→working': {
    openProgressPopover: false,
    closeProgressPopover: false,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'intervention→quiet': {
    openProgressPopover: false,
    closeProgressPopover: true,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: false,
  },
  'any→intervention': {
    openProgressPopover: true,
    closeProgressPopover: false,
    autoOpenPanel: null,
    autoOpenPanelView: null,
    flashStatusBadge: true,
  },
};

export function getTransitionEffect(transition: AttentionTransition): AttentionTransitionEffect {
  return TRANSITION_EFFECTS[transition];
}
