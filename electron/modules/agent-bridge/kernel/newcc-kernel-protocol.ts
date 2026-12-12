export const NEWCC_KERNEL_PROTOCOL_VERSION = '2026-06-02';

export const NEWCC_KERNEL_CONTROL_TYPES = [
  'message',
  'control.message',
  'control.steer',
  'control.append',
  'control.cancel',
] as const;

export const NEWCC_KERNEL_EVENT_TYPES = [
  'message.start',
  'message.delta',
  'message.complete',
  'reasoning.start',
  'reasoning.delta',
  'reasoning.complete',
  'tool.request',
  'tool.cancel',
  'tool.result',
  'tool.error',
  'approval.request',
  'diff',
  'terminal',
  'browser',
  'artifact',
  'memory.proposal',
  'skill.proposal',
  'usage',
  'error',
  'complete',
] as const;
