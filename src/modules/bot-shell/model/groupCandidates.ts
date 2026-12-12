import { isCliBackedDirectCard } from '../../../shared/lib/botBackendStorage';
import type { BotGroupMemberInput } from './groupTypes';
import type { BotCardView } from './types';

/** Keep inline drafts and the creation modal on the same durable profile/handle rules. */
export function groupCandidates(cards: readonly BotCardView[]): BotGroupMemberInput[] {
  const profiles = new Set<string>();
  const handles = new Set(['all', 'everyone']);
  return [...cards]
    .sort((a, b) => Number(b.profile === null) - Number(a.profile === null))
    .flatMap((card) => {
      const profile = card.profile ?? 'default';
      const key = profile.toLocaleLowerCase();
      if (
        card.kind !== 'direct' ||
        card.sessionId ||
        isCliBackedDirectCard(card) ||
        profiles.has(key)
      )
        return [];
      profiles.add(key);
      const base =
        (card.profile === null ? 'chief' : profile)
          .toLowerCase()
          .replace(/[^a-z0-9._:-]+/g, '-')
          .replace(/^[^a-z0-9]+/, '')
          .slice(0, 50) || 'bot';
      let handle = base;
      for (let suffix = 2; handles.has(handle); suffix++) handle = `${base}-${suffix}`;
      handles.add(handle);
      return [{ member_id: profile, profile, handle, display_name: card.displayName }];
    });
}

const normalizeTarget = (value: string) => value.trim().replace(/^@/, '').toLowerCase();
const chiefAliases = new Set(['hermes', 'oriacore', 'oria-core']);
const reservedAliases = new Set(['all', 'everyone', 'user', 'default', ...chiefAliases]);

/** Friendly-name forms advertised by the runtime's bot_mode_probe.alias_forms. */
function friendlyNameForms(value: string): string[] {
  const name = normalizeTarget(value);
  return [
    name.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''),
    name.replace(/[^a-z0-9_-]+/g, ''),
  ].filter((form) => /^[a-z0-9][a-z0-9_-]*$/.test(form) && !reservedAliases.has(form));
}

/** Resolve a message_agent target to its durable direct sidebar Bot. */
export function resolveTaskBotTarget(
  cards: readonly BotCardView[],
  target: string | undefined
): BotCardView | undefined {
  const wanted = normalizeTarget(target ?? '');
  // Connection-qualified and peer targets must never open an unrelated local Bot.
  if (!wanted || /[@/]/.test(wanted)) return undefined;

  const directCards = cards.filter((card) => card.kind === 'direct' && !card.sessionId);
  const candidates = groupCandidates(directCards);
  const cardFor = (member: BotGroupMemberInput | undefined) =>
    member
      ? directCards.find(
          (card) => normalizeTarget(card.profile ?? 'default') === normalizeTarget(member.profile)
        )
      : undefined;

  // Folder ids win over every display alias, including the default's runtime @hermes alias.
  const exact = candidates.find((member) => normalizeTarget(member.profile) === wanted);
  if (exact) return cardFor(exact);
  if (chiefAliases.has(wanted)) {
    return cardFor(candidates.find((member) => member.profile === 'default'));
  }

  const handle = candidates.find((member) => normalizeTarget(member.handle ?? '') === wanted);
  if (handle) return cardFor(handle);
  if (reservedAliases.has(wanted)) return undefined;

  const forms = new Set([wanted, ...friendlyNameForms(wanted)]);
  const matches = candidates.filter((member) => {
    const displayName = member.display_name ?? '';
    return (
      normalizeTarget(displayName) === wanted ||
      friendlyNameForms(displayName).some((form) => forms.has(form))
    );
  });
  // The runtime refuses ambiguous friendly names instead of guessing a recipient.
  return matches.length === 1 ? cardFor(matches[0]) : undefined;
}
