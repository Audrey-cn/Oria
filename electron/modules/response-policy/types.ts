export type ResponseToneProfile = 'codex-strict' | 'balanced';

export type ResponsePolicyMode = 'chat' | 'code' | 'side-chat' | 'plan';

export interface ResponsePolicyContext {
  mode?: ResponsePolicyMode;
  profile?: ResponseToneProfile;
  providerId?: string;
  modelId?: string;
}

export interface SanitizeAssistantTextOptions {
  mode?: ResponsePolicyMode;
  profile?: ResponseToneProfile;
  streaming?: boolean;
}

export interface SanitizeAssistantTextResult {
  text: string;
  changed: boolean;
  reasons: string[];
  originalLength: number;
  sanitizedLength: number;
}

export interface SanitizedStreamChunk {
  text: string;
  accumulated: string;
  result: SanitizeAssistantTextResult;
  held: boolean;
}

export interface StructuredPlanStep {
  description: string;
}

export interface StructuredPlanOutput {
  kind: 'plan';
  summary?: string;
  steps: StructuredPlanStep[];
}

export interface StructuredFinalOutput {
  kind: 'final';
  summary: string;
  changedFiles?: string[];
  warnings?: string[];
  nextSteps?: string[];
}

export interface StructuredErrorOutput {
  kind: 'error';
  rootCause: string;
  resolution?: string;
  warnings?: string[];
}

export type StructuredAssistantOutput =
  | StructuredPlanOutput
  | StructuredFinalOutput
  | StructuredErrorOutput;
