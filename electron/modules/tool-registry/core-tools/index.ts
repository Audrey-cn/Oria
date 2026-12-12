import type { AgentTool } from '@oria/agent-core';

import { buildApplyPatchTool, type ChangeTrackerPort } from './apply-patch';
import { buildEditFileTool } from './edit-file';
import { buildReadFilesTool } from './read-files';
import {
  buildRunCommandTool,
  type BackgroundTaskLauncherPort,
  type CommandExecutorPort,
} from './run-command';
export type { BackgroundTaskLauncherPort, CommandExecutorPort } from './run-command';
import { buildSearchCodebaseTool } from './search-codebase';
import {
  buildResearchEvidenceValidatorTool,
  buildWebResearchTools,
  type WebToolOptions,
} from './web-tools';

export interface NewCcCoreToolsOptions {
  commandExecutor?: CommandExecutorPort;
  backgroundTasks?: BackgroundTaskLauncherPort;
  changeTracker?: ChangeTrackerPort;
  commandTimeoutMs?: number;
  commandTerminationGraceMs?: number;
  maxCommandOutputChars?: number;
  maxSearchResults?: number;
  maxSearchOutputChars?: number;
  fetchImpl?: WebToolOptions['fetchImpl'];
  dnsLookup?: WebToolOptions['dnsLookup'];
  webTimeoutMs?: WebToolOptions['timeoutMs'];
  searchConfig?: WebToolOptions['searchConfig'];
}

export function buildNewCcCoreTools(cwd: string, options: NewCcCoreToolsOptions = {}): AgentTool[] {
  return [
    buildReadFilesTool(cwd),
    buildSearchCodebaseTool(cwd, {
      maxResults: options.maxSearchResults,
      maxOutputChars: options.maxSearchOutputChars,
    }),
    ...buildWebResearchTools({
      fetchImpl: options.fetchImpl,
      dnsLookup: options.dnsLookup,
      timeoutMs: options.webTimeoutMs,
      searchConfig: options.searchConfig,
    }),
    buildResearchEvidenceValidatorTool(),
    buildRunCommandTool(cwd, {
      commandExecutor: options.commandExecutor,
      backgroundTasks: options.backgroundTasks,
      timeoutMs: options.commandTimeoutMs,
      terminationGraceMs: options.commandTerminationGraceMs,
      maxOutputChars: options.maxCommandOutputChars,
    }),
    buildEditFileTool(cwd, { changeTracker: options.changeTracker }),
    buildApplyPatchTool(cwd, { changeTracker: options.changeTracker }),
  ];
}

export { buildApplyPatchTool } from './apply-patch';
export { buildEditFileTool } from './edit-file';
export { buildReadFilesTool } from './read-files';
export { buildRunCommandTool } from './run-command';
export { buildSearchCodebaseTool } from './search-codebase';
export {
  buildFetchWebContentTool,
  buildResearchEvidenceValidatorTool,
  buildSearchWebTool,
  buildSearchGitHubRepositoriesTool,
  buildWebResearchTools,
  parseBingResults,
} from './web-tools';
export type { WebSearchConfig, WebToolOptions } from './web-tools';
