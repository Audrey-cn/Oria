export interface HarnessFocusEvent {
  focus: string;
  updatedAt: string;
}

export interface HarnessStepItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
}

export interface HarnessStepsEvent {
  steps: HarnessStepItem[];
  totalCount: number;
  completedCount: number;
  inProgressCount: number;
  failedCount: number;
  percent: number;
  updatedAt: string;
}

export interface HarnessClarificationQuestion {
  question: string;
  options: string[];
  isMultiSelect: boolean;
}

export interface HarnessQuestionEvent {
  questions: HarnessClarificationQuestion[];
  createdAt: string;
}

export interface HarnessBrowserHostFactsView {
  visitedOrigins: string[];
  blockedOrigins: Array<{ origin: string; reason: string }>;
  evidenceScreenshots: Array<{ path: string; sha256: string; origin: string }>;
  pauseReason: string;
  finalUrl?: string;
}

export interface HarnessBrowserClaimAuditView {
  claimedOrigins: string[];
  unverifiedOrigins: string[];
}
