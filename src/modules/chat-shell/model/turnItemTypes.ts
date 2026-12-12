export type TurnItemType =
  | 'assistant-message'
  | 'task-plan'
  | 'reasoning-summary'
  | 'command'
  | 'patch'
  | 'tool'
  | 'artifact'
  | 'outcome';

export type TurnItemStatus = 'pending' | 'running' | 'complete' | 'error';

export interface TurnItemBase {
  id: string;
  sessionId: string;
  runId?: string;
  stepId?: string;
  type: TurnItemType;
  status: TurnItemStatus;
  timestamp: Date;
  title: string;
}

export interface AssistantMessageTurnItem extends TurnItemBase {
  type: 'assistant-message';
  delta?: string;
  accumulated?: string;
  source?: string;
}

export interface TaskPlanTurnItem extends TurnItemBase {
  type: 'task-plan';
  steps: { id: string; title: string; status: TurnItemStatus }[];
  completedCount: number;
  totalCount: number;
}

export interface ReasoningSummaryTurnItem extends TurnItemBase {
  type: 'reasoning-summary';
  summary: string;
}

export interface CommandTurnItem extends TurnItemBase {
  type: 'command';
  command: string;
  output?: string;
  exitCode?: number;
  targets?: { type: string; value: string }[];
}

export interface PatchTurnItem extends TurnItemBase {
  type: 'patch';
  filePath: string;
  diff?: string;
  additions?: number;
  deletions?: number;
}

export interface ToolTurnItem extends TurnItemBase {
  type: 'tool';
  toolName: string;
  input?: Record<string, unknown>;
  result?: string;
  risk?: 'safe' | 'cautious' | 'dangerous' | 'blocked';
}

export interface ArtifactTurnItem extends TurnItemBase {
  type: 'artifact';
  artifactType: 'file' | 'url' | 'terminal' | 'changes' | 'preview' | 'text';
  value: string;
  summary?: string;
}

export interface OutcomeTurnItem extends TurnItemBase {
  type: 'outcome';
  content: string;
  changedFiles?: { path: string; kind: string; additions?: number; deletions?: number }[];
  hasErrors: boolean;
}

export type TurnItem =
  | AssistantMessageTurnItem
  | TaskPlanTurnItem
  | ReasoningSummaryTurnItem
  | CommandTurnItem
  | PatchTurnItem
  | ToolTurnItem
  | ArtifactTurnItem
  | OutcomeTurnItem;

export type TaskSopItem = TaskPlanTurnItem;
export type MainOutputItem =
  | AssistantMessageTurnItem
  | ReasoningSummaryTurnItem
  | CommandTurnItem
  | PatchTurnItem
  | ToolTurnItem;
export type ArtifactIndexItem = ArtifactTurnItem | OutcomeTurnItem;

export interface ThreeStreamState {
  taskSop: TaskSopItem[];
  mainOutput: MainOutputItem[];
  artifactIndex: ArtifactIndexItem[];
  all: TurnItem[];
}

export function classifyTurnItem(item: TurnItem): 'taskSop' | 'mainOutput' | 'artifactIndex' {
  switch (item.type) {
    case 'task-plan':
      return 'taskSop';
    case 'artifact':
    case 'outcome':
      return 'artifactIndex';
    default:
      return 'mainOutput';
  }
}

export function buildThreeStreamState(items: TurnItem[]): ThreeStreamState {
  const taskSop: TaskSopItem[] = [];
  const mainOutput: MainOutputItem[] = [];
  const artifactIndex: ArtifactIndexItem[] = [];

  for (const item of items) {
    switch (classifyTurnItem(item)) {
      case 'taskSop':
        taskSop.push(item as TaskSopItem);
        break;
      case 'mainOutput':
        mainOutput.push(item as MainOutputItem);
        break;
      case 'artifactIndex':
        artifactIndex.push(item as ArtifactIndexItem);
        break;
    }
  }

  return { taskSop, mainOutput, artifactIndex, all: items };
}
