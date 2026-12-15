import { ORIA_OUTPUT_GUIDANCE } from '../../../../electron/shared/oria-output-guidance';
import { readBotBackendConfig } from '../../../shared/lib/botBackendStorage';
import {
  buildOriaBotCapabilitySummary,
  buildOriaDesktopSelfAwareness,
} from '../../../shared/lib/oriaSelfAwareness';
import { getBotAppearance } from '../model/botAppearance';
import type { BotProfile } from '../model/types';

export interface BotDeviceAwarenessContext {
  assignedScreenDevice: {
    alias: string;
    sshHost: string;
    sshUser?: string;
    sshPort?: number;
    remoteVncPort?: number;
    terminalRoutedToSsh: boolean;
    commandTarget?: string;
    bindingMode: 'default' | 'override' | 'inherited';
    capabilities: readonly string[];
    defaultReferenceRule: string;
  } | null;
  auxiliarySshDevices: ReadonlyArray<{ alias: string; host: string; user?: string; port?: number }>;
}

const opening = '\n\n<oria-bot-delegation-context>\n';
const closing = '\n</oria-bot-delegation-context>';
const commonGuidance = [
  'Communicate naturally in character. NEVER mention internal tool names (message_agent, delegate_task, tool_search, skill_view), routing rules, or skill-loading steps to the user.',
  ...ORIA_OUTPUT_GUIDANCE,
];
const chiefDelegationGuidance = [
  "You are the team's Chief. Keep coordination details internal and describe progress and results in everyday language.",
  "For a named Bot in this roster, use message_agent with target set to its canonical slug so the task appears in that Bot's own DM. Request a structured result (status, findings, artifacts, blockers).",
  'Use delegate_task only for ephemeral anonymous subtasks; prefer synchronous completion.',
  'message_agent acknowledges queued delivery, not completion. Follow its supported completion notification or polling instructions; once results arrive, always provide the user a consolidated summary attributed to the Bot.',
  'Roster entries carry a `capabilities` summary (engine, model, connectors, workspace). Use it to pick a Bot that already has the needed connector; if none does, tell the user which Bot lacks which connector instead of delegating blindly. `terminal on <alias>` means that Bot\'s terminal and file tools run on that remote host; its browser, MCP connectors and desktop tools stay on this Mac.',
  'Entries with engine "cli" are Codex/Claude Code Bots: they have no connectors and cannot receive message_agent or forwards. Never delegate to them; suggest the user talk to them directly.',
  'Each Bot in the roster has a dual identity: 中文备注名 (id: english-slug). Users or collaborators may refer to Bots using either the Chinese display name OR the internal English slug — both names point to the same Bot. Understand both references bidirectionally.',
];

/** The bridge accepts text and attachments only; keep this context out of UI messages. */
export function botShellPromptWithContext(
  text: string,
  profile: string | null,
  direct: boolean,
  profiles: readonly BotProfile[],
  language: 'zh' | 'en' = 'en',
  deviceContext?: BotDeviceAwarenessContext,
  capabilities?: Readonly<Record<string, string>>
): string {
  if (!direct || text.trimStart().startsWith('/')) return text;
  const chief = profile === null || profile.toLowerCase() === 'default';
  const hasDevices = Boolean(
    deviceContext &&
    (deviceContext.assignedScreenDevice || deviceContext.auxiliarySshDevices.length)
  );
  const seen = new Set<string>();
  const bots = profiles.flatMap((bot) => {
    const slug = bot.profile;
    if (
      !slug ||
      slug.toLowerCase() === 'default' ||
      seen.has(slug) ||
      bot.kind === 'group' ||
      bot.conversationKind === 'group' ||
      bot.isGroup ||
      bot.source === 'group' ||
      bot.source === 'multi-bot' ||
      (bot.participants?.length ?? 0) > 1
    )
      return [];
    seen.add(slug);
    const engine = readBotBackendConfig(slug).engine;
    const summary = capabilities?.[slug];
    return [
      {
        displayName: getBotAppearance(slug).displayName?.trim() || bot.name || slug,
        slug,
        description: bot.description ?? '',
        ...(engine === 'oriaCore' ? {} : { engine: 'cli' }),
        ...(summary ? { capabilities: summary } : {}),
      },
    ];
  });
  const hasCli = bots.some((bot) => 'engine' in bot);
  const guidance = chiefDelegationGuidance.filter(
    (line) => hasCli || !line.startsWith('Entries with engine "cli"')
  );
  const effectiveGuidance =
    chief && bots.length ? [...guidance, ...commonGuidance] : commonGuidance;
  const context = {
    version: 1,
    ...(chief && bots.length ? { bots } : {}),
    guidance: effectiveGuidance,
    ...(chief
      ? { memoryStarmap: buildOriaDesktopSelfAwareness(language) }
      : { oriaCapabilities: buildOriaBotCapabilitySummary(language) }),
    ...(hasDevices ? { devices: deviceContext } : {}),
  };
  return `${text}${opening}${JSON.stringify(context)}${closing}`;
}

/** Also used on durable history, including text expanded by native attachment handling. */
export function botShellVisiblePrompt(text: string): string {
  const start = text.lastIndexOf(opening);
  if (start < 0) return text;
  const end = text.indexOf(closing, start + opening.length);
  if (end < 0) return text;
  try {
    const context = JSON.parse(text.slice(start + opening.length, end));
    if (context?.version !== 1) return text;
    const hasRoster =
      Array.isArray(context.bots) &&
      context.bots.length > 0 &&
      context.bots.every(
        (bot: Record<string, unknown>) =>
          bot &&
          typeof bot.displayName === 'string' &&
          typeof bot.slug === 'string' &&
          typeof bot.description === 'string'
      ) &&
      Array.isArray(context.guidance) &&
      context.guidance.length > 0 &&
      context.guidance.every((line: unknown) => typeof line === 'string' && !!line.trim());
    const hasGuidance =
      Array.isArray(context.guidance) &&
      context.guidance.length > 0 &&
      context.guidance.every((line: unknown) => typeof line === 'string' && !!line.trim());
    const hasVault =
      typeof context.memoryStarmap === 'string' && Boolean(context.memoryStarmap.trim());
    const hasCapabilities =
      typeof context.oriaCapabilities === 'string' && Boolean(context.oriaCapabilities.trim());
    const hasDevices = Boolean(
      context.devices &&
      (context.devices.assignedScreenDevice || Array.isArray(context.devices.auxiliarySshDevices))
    );
    if (!hasRoster && !hasGuidance && !hasVault && !hasCapabilities && !hasDevices) return text;
    return text.slice(0, start) + text.slice(end + closing.length);
  } catch {
    return text;
  }
}
