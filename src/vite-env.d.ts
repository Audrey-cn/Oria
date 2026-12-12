/// <reference types="vite/client" />

import type { AdvisoryAgentId } from './modules/desktop-bridge';
import type { BotTaskLedgerApi } from '../electron/shared/bot-task-ledger';

declare global {
  interface ElectronAPI {
    botTaskLedger: BotTaskLedgerApi;
  }

  const process: {
    versions: {
      electron?: string;
      chrome?: string;
      node?: string;
    };
  };
  type BrowserRuntimeSource =
    'desktop-shell' | 'browser-mock' | 'renderer-preview' | 'desktop-window' | 'unavailable';
  type BrowserCapabilityStatus = 'available' | 'mock' | 'unavailable';

  interface BrowserRuntimeCapability {
    id: 'viewport' | 'visibility' | 'pageAssets';
    description: string;
    scope: 'browser' | 'tab';
    status: BrowserCapabilityStatus;
    source: BrowserRuntimeSource;
  }

  interface BrowserCapabilitiesResponse {
    ok: boolean;
    source: BrowserRuntimeSource;
    browser: BrowserRuntimeCapability[];
    tab: BrowserRuntimeCapability[];
    assets?: Array<{ type: string; url: string }>;
    error?: string;
  }

  interface ProviderModelCapabilities {
    nativeThinking?: boolean;
    nativeThinkingParameter?: 'reasoning_effort' | 'reasoning';
    temperature?: boolean;
    maxTokens?: boolean;
    maxCompletionTokens?: boolean;
    source?: 'provider-metadata' | 'heuristic' | 'unknown';
    notes?: string[];
  }

  interface ProviderModelDescriptor {
    id: string;
    name: string;
    capabilities?: ProviderModelCapabilities;
    contextWindowTokens?: number;
    maxOutputTokens?: number;
    contextWindowSource?: 'provider-metadata' | 'built-in-catalog';
  }

  type ChangeReviewStatus = 'pending' | 'accepted' | 'reverted';

  interface ChangeComment {
    id: string;
    filePath: string;
    hunkIndex?: number;
    line?: number;
    text: string;
    author: 'user' | 'ai';
    createdAt: string;
    resolved?: boolean;
  }

  interface FileStageState {
    filePath: string;
    staged: boolean;
    unstaged: boolean;
    untracked: boolean;
  }

  interface ChangesState {
    version: string;
    rootPath: string;
    changes: Record<
      string,
      {
        status: ChangeReviewStatus;
        timestamp: string;
        diff?: string;
      }
    >;
    hunks?: Record<string, Record<number, ChangeReviewStatus>>;
    comments?: Record<string, ChangeComment[]>;
    updatedAt: string;
  }

  interface AgentMessageRequest {
    sessionId: string;
    message: string;
    originalUserMessage?: string;
    mode?: 'chat' | 'code' | 'side-chat' | 'plan';
    parentSessionId?: string;
    parentTitle?: string;
    attachmentPaths?: string[];
    recentFilePaths?: string[];
    projectContext?: {
      name: string;
      rootPath: string;
    };
    contextControls?: {
      pinnedItemIds?: string[];
      excludedItemIds?: string[];
    };
    modelPreferences?: {
      intelligence: 'standard' | 'high';
      speed: 'standard' | 'fast';
      thinking: 'auto' | 'on';
    };
    kernelId?: string;
    messageIds?: {
      user: string;
      assistant: string;
    };
    advisory?: {
      agentId: AdvisoryAgentId;
      mode: 'read-only-advisory';
      source: 'user-mention';
    };
  }

  interface AgentMessageResponse {
    id: string;
    role: 'assistant';
    content: string;
    createdAt: string;
    source: 'browser-preview' | 'fallback' | 'newcc-native';
  }

  interface Window {
    find?: (
      query: string,
      caseSensitive?: boolean,
      backwards?: boolean,
      wrapAround?: boolean,
      wholeWord?: boolean,
      searchInFrames?: boolean,
      showDialog?: boolean
    ) => boolean;
    __NEW_CC_BROWSER_RUNTIME__?: {
      kind: 'browser-mock';
      version: string;
      label: {
        zh: string;
        en: string;
      };
    };
    electronAPI: ElectronAPI;
  }
}

export {};
