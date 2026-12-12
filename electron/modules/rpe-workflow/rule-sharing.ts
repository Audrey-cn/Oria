import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { RpeRuleSharing, RpeHostCapabilities } from '../../shared/rpe-workflow';
import {
  activeRecipeIds,
  experienceScope,
  fingerprint,
  missingReuseChoice,
} from '../rsi/rpe-experience';
import type { RsiRpeSignal } from '../rsi/rpe-evolve';
import { workflowContext } from './experience';
import { liveRpeProfiles } from './mcp-recovery';
import type { RpeDurableLinkage } from './store';

type Link = RpeDurableLinkage;
type Vault = (profile?: string) => Promise<string | null>;
type Change = { operationId: string; revision: string; recipientToken: string | null };

// Quoted examples and file contents are not instructions. A rejected or ambiguous
// sharing request also suppresses the recipient's own automatic defaults.
type SharedRequest = {
  request?: string;
  sender?: string;
  clarify?: ReturnType<typeof missingReuseChoice>;
};
export function sharedRequest(text: string): SharedRequest | undefined {
  if (!/(?:分享|共享)(?:给我)?的|\bshared\s+(?:rule|setting|format|filter|dedup)/iu.test(text))
    return;
  const instruction = text.replace(
    /"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|‘[^’\n]*’|\x60[^\x60\n]*\x60|(?<!\w)'[^'\n]*'/gu,
    ' '
  );
  const deny =
    /(?:不|勿|别|无需|不用|禁止|不要|不必)\s*(?:再)?(?:沿用|采用|使用|复用|套用|按|用)|\b(?:never|not|don['’]t)\s+(?:use|reuse|apply|follow)\b/iu;
  if (deny.test(instruction)) return {};
  const zh =
    /(?:^|[\s，,。；;：:])(?:请|请你|帮我)?(?:沿用|采用|使用|复用|套用|按|用)\s*([\p{L}\p{N}_-]{1,64}?)?\s*(?:分享|共享)(?:给我)?的(?:规则|设置|格式|筛选列|去重列|去重键)/iu.exec(
      instruction
    );
  const en =
    /\b(?:use|reuse|apply|follow) (?:the |a )?(?:([\p{L}\p{N}_-]+)['’]s )?shared (?:rule|settings?|format|filter column|deduplication keys?)\b(?: from ([\p{L}\p{N}_-]+))?/iu.exec(
      instruction
    );
  if (!zh && !en) return {};
  const request = '按上次的规则，' + text;
  const clarify = missingReuseChoice(request, true);
  const named = zh?.[1] ?? en?.[1] ?? en?.[2];
  if (
    (zh && en) ||
    (en?.[1] && en?.[2]) ||
    (instruction.match(/(?:分享|共享)(?:给我)?的|\bshared\b/giu)?.length ?? 0) !== 1
  )
    return { clarify };
  const sender =
    named && !/^(?:伙伴|对方|其他伙伴|partner)$/iu.test(named) ? named.toLowerCase() : undefined;
  return { request, sender, clarify };
}

async function identities(ownerId: number, only?: string[]) {
  const profiles = await liveRpeProfiles(ownerId);
  if (!profiles || profiles.length > 256) return [];
  const entries = await Promise.all(
    profiles.map(async (entry) => {
      const profile = entry.profile ?? 'default';
      if (only && !only.includes(profile)) return;
      if (!isAbsolute(entry.path) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)) return;
      try {
        const info = await lstat(entry.path, { bigint: true });
        if (!info.isDirectory() || !info.ino) return;
        const path = await realpath(entry.path);
        const token = fingerprint(
          profile,
          path,
          String(info.dev),
          String(info.ino),
          String(info.birthtimeNs)
        );
        return { profile, name: entry.isDefault ? 'Oria' : entry.name, token, path };
      } catch {
        return;
      }
    })
  );
  return entries
    .filter((row) => row !== undefined)
    .filter(
      (row, _, all) =>
        !all.some(
          (other) => other !== row && (row.profile === other.profile || row.path === other.path)
        )
    );
}

function receiptFor(link: Link, rows: Map<string, RsiRpeSignal>) {
  if (
    !link.learnedRun ||
    !link.reviewSessionId ||
    !link.experienceProfile ||
    link.experienceScope !== experienceScope(link.experienceProfile, link.workspace)
  )
    return;
  const eventId = fingerprint(link.experienceScope, link.operationId, link.learnedRun);
  const row = rows.get(eventId);
  if (!row?.recipe || row.scope !== link.experienceScope) return;
  const receipt = fingerprint(eventId, row.version, row.capability, row.recipe, row.timestamp);
  const { recipe } = row;
  const rule =
    'style' in recipe
      ? 'json.normalize · ' + recipe.style
      : 'column' in recipe
        ? 'tabular.filter · ' + recipe.column + ' = …'
        : 'tabular.deduplicate · ' + recipe.keys.join(' + ');
  return { row, receipt, rule };
}

async function currentRows(directory: string) {
  const { readRsiRpeSignals } = await import('../rsi/rpe-evolve');
  const rows = await readRsiRpeSignals(directory);
  const active = activeRecipeIds(rows);
  const result = new Map<string, RsiRpeSignal>();
  for (const row of rows)
    if (row.eventId && active.has(row.eventId) && !result.has(row.eventId))
      result.set(row.eventId, row);
  return result;
}

export function createRuleSharing(options: {
  links: Map<string, Link>;
  vault?: Vault;
  validateOwner(ownerId: number, link: Link): Promise<boolean>;
  enabled(link: Link): boolean;
  persist(): void;
}) {
  const { vault } = options;
  async function access(
    ownerId: number,
    operationId: string,
    change?: Change
  ): Promise<RpeRuleSharing | null> {
    const link = options.links.get(operationId);
    if (!vault || !link?.experienceProfile || !(await options.validateOwner(ownerId, link)))
      return null;
    const profile = link.experienceProfile;
    const directory = await vault(profile);
    if (!directory) return null;
    const catalog = await identities(ownerId);
    const sender = catalog.find((item) => item.profile === profile);
    if (!sender) return null;
    const eligible = change
      ? catalog
      : (
          await Promise.all(
            catalog.map(async (item) =>
              item !== sender && (await vault(item.profile)) === directory ? item : undefined
            )
          )
        ).filter((item) => item !== undefined);
    const { withVault } = await import('../memory/vault');
    return withVault(directory, async (dir) => {
      const verified = receiptFor(link, await currentRows(dir));
      if (
        !verified ||
        !(await options.validateOwner(ownerId, link)) ||
        (await vault(profile)) !== directory
      )
        return null;
      const { receipt, rule } = verified;
      const revision = fingerprint(receipt, sender.token, link.sharing?.revision);
      const recipients = eligible
        .filter((item) => item !== sender)
        .map(({ profile, name, token }) => ({
          profile,
          name,
          token: fingerprint(receipt, token),
        }));
      const grant = link.sharing?.grant;
      const sharedWith =
        grant?.receipt === receipt && grant.sender === sender.token
          ? (recipients.find((r) => r.token === grant.recipient)?.profile ?? null)
          : null;
      if (change) {
        const { recipientToken } = change;
        if (change.revision !== revision) return null;
        const target = recipients.find((r) => r.token === recipientToken);
        if (recipientToken !== null && (!target || (await vault(target.profile)) !== directory))
          return null;
        if (!(await options.validateOwner(ownerId, link))) return null;
        const current = await identities(ownerId, target ? [profile, target.profile] : [profile]);
        // Directory replacement while an async check is pending voids this choice.
        if (
          !current.some((item) => item.token === sender.token) ||
          (target &&
            !current.some((item) => fingerprint(receipt, item.token) === recipientToken)) ||
          !options.enabled(link) ||
          fingerprint(receipt, sender.token, link.sharing?.revision) !== revision
        )
          return null;
        const previous = link.sharing;
        link.sharing = {
          revision: fingerprint(randomUUID()),
          ...(recipientToken
            ? { grant: { sender: sender.token, recipient: recipientToken, receipt } }
            : {}),
        };
        try {
          options.persist();
        } catch (error) {
          link.sharing = previous;
          throw error;
        }
      }
      return { recipients, sharedWith, revision, rule };
    });
  }

  async function sharedHint(
    ownerId: number,
    profile: string,
    directory: string,
    root: string,
    selection: SharedRequest,
    readiness: RpeHostCapabilities['contractReadiness'],
    isLive: () => Promise<boolean>
  ) {
    if (!vault || !selection.request) return;
    const text = selection.request;
    const candidates = [...options.links.values()].filter(
      (link) =>
        link.sharing?.grant &&
        link.workspace === root &&
        link.experienceProfile !== profile &&
        options.enabled(link)
    );
    if (!candidates.length) return;
    const catalog = await identities(ownerId);
    const target = catalog.find((item) => item.profile === profile);
    if (!target) return;
    const sources = selection.sender
      ? catalog.filter(
          (item) =>
            item.profile === selection.sender || item.name.toLowerCase() === selection.sender
        )
      : catalog;
    if (selection.sender && sources.length !== 1) return;
    const { withVault } = await import('../memory/vault');
    return withVault(directory, async (dir) => {
      const rows = await currentRows(dir);
      let match: { hint: string; link: Link; sender: string; sharing: Link['sharing'] } | undefined;
      for (const link of candidates) {
        const verified = receiptFor(link, rows);
        const grant = link.sharing?.grant;
        if (
          !verified ||
          !grant ||
          grant.receipt !== verified.receipt ||
          grant.recipient !== fingerprint(verified.receipt, target.token) ||
          !sources.some(
            (item) => item.profile === link.experienceProfile && item.token === grant.sender
          )
        )
          continue;
        const sender = link.experienceProfile!;
        if ((await vault(sender)) !== directory) continue;
        // Match only the granted event. Never expose the sender's other rules, text or proposals.
        const { hint } = await workflowContext(
          dir,
          link.experienceScope!,
          root,
          text,
          readiness,
          verified.row
        );
        if (!hint) continue;
        if (match) return; // More than one sender matches. Ask rather than picking by timestamp.
        match = { hint, link, sender, sharing: link.sharing };
      }
      if (
        !match ||
        (await vault(profile)) !== directory ||
        (await vault(match.sender)) !== directory ||
        !(await isLive())
      )
        return;
      const current = await identities(ownerId, [profile, match.sender]);
      if (
        !current.some((item) => item.token === target.token) ||
        !current.some((item) => item.token === match.sharing?.grant?.sender) ||
        match.link.sharing !== match.sharing ||
        !options.enabled(match.link)
      )
        return;
      return match.hint;
    });
  }
  return {
    getRuleSharing: (ownerId: number, id: string) => access(ownerId, id),
    setRuleSharing: async (ownerId: number, input: Change) =>
      !!(await access(ownerId, input.operationId, input)),
    sharedHint,
  };
}
