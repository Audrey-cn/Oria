import '../../../shared/ui/proposal-card.css';
import { formatBotUserError } from '../model/botErrorFormatting';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { readBotConnectors } from '../model/botCapabilityLoader';
import { readBotBackendConfig } from '../../../shared/lib/botBackendStorage';
import { openProfileConnectorsInSettings } from '../../../shared/lib/connectorNavigation';
import { ArrowUpRight, Check, ChevronDown, Pencil, Users } from 'lucide-react';
import type { BotGroupsController } from '../hooks/useBotGroups';
import type { BotShellController } from '../hooks/useBotShell';
import { botOrbPalettes, resolveBotAppearance } from '../model/botAppearance';
import { isObjectCompanionId } from '../model/objectCompanions';
import type {
  BotApprovalRequest,
  BotDraft,
  BotTaskRecovery,
  GroupDraft,
} from '../model/botInteractiveCards';
import {
  botDraftFingerprintKey,
  groupDraftFingerprintKey,
  isBotAlreadyExistsError,
  lookupDraftConfirmation,
  normalizeBotProfileKey,
  readBotDraftReceipts,
  reconcileBotDraftCard,
  reconcileGroupDraftCard,
  saveBotDraftReceipt,
  subscribeBotDraftReceipts,
  type DraftConfirmation,
} from '../model/botInteractiveCardReceipts';
import { groupCandidates, resolveTaskBotTarget } from '../model/groupCandidates';
import type { BotGroupMemberInput } from '../model/groupTypes';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotOrb, BotOrbAppearanceContext } from './BotOrb';
import { BotMarkdown } from './BotMarkdown';
import { ApprovalCard, type ApprovalDecision } from '../../../shared/ui/ApprovalCard';
import './bot-interactive-cards.css';

const DraftConfirmationsContext = createContext<{
  confirmations: Readonly<Record<string, DraftConfirmation>>;
  confirm: (
    memoryKeys: readonly (string | undefined)[],
    value: DraftConfirmation,
    persistKeys?: readonly (string | undefined)[]
  ) => void;
  fields: Readonly<Record<string, unknown>>;
  setField: (id: string, value: unknown) => void;
} | null>(null);

/** Keep creation receipts across conversation navigation and app restarts. */
export function BotInteractiveCardsProvider({ children }: { children: ReactNode }) {
  const [confirmations, setConfirmations] = useState<Record<string, DraftConfirmation>>(() =>
    readBotDraftReceipts()
  );
  const [fields, setFields] = useState<Record<string, unknown>>({});

  useEffect(() => {
    return subscribeBotDraftReceipts((stored) => {
      setConfirmations((previous) => ({ ...previous, ...stored }));
    });
  }, []);

  const confirm = useCallback(
    (
      memoryKeys: readonly (string | undefined)[],
      value: DraftConfirmation,
      persistKeys?: readonly (string | undefined)[]
    ) => {
      const normalizedMemoryKeys = [
        ...new Set(
          [...memoryKeys, ...(persistKeys ?? [])].filter(
            (key): key is string => typeof key === 'string' && key.trim().length > 0
          )
        ),
      ];
      if (!normalizedMemoryKeys.length) return;
      const stamped: DraftConfirmation = {
        ...value,
        confirmedAt: value.confirmedAt ?? Date.now(),
      };
      if (persistKeys?.length) {
        saveBotDraftReceipt(persistKeys, stamped);
      }
      setConfirmations((previous) => {
        const next = { ...previous };
        for (const key of normalizedMemoryKeys) next[key] = stamped;
        return next;
      });
    },
    []
  );
  const setField = useCallback((id: string, value: unknown) => {
    setFields((previous) => ({ ...previous, [id]: value }));
  }, []);
  const value = useMemo(
    () => ({ confirmations, confirm, fields, setField }),
    [confirmations, confirm, fields, setField]
  );
  return (
    <DraftConfirmationsContext.Provider value={value}>
      {children}
    </DraftConfirmationsContext.Provider>
  );
}

function useDraftField<T>(
  cardId: string | undefined,
  field: string,
  initial: T | (() => T)
): [T, (value: T) => void] {
  const store = useContext(DraftConfirmationsContext);
  const [local, setLocal] = useState<T>(initial);
  const key = cardId ? `${cardId}:${field}` : undefined;
  const value =
    key && store && Object.prototype.hasOwnProperty.call(store.fields, key)
      ? (store.fields[key] as T)
      : local;
  return [
    value,
    (next) => {
      setLocal(next);
      if (key) store?.setField(key, next);
    },
  ];
}

function suggestSlug(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const ascii = trimmed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_]+$/g, '')
    .slice(0, 64)
    .replace(/[-_]+$/g, '');
  if (ascii) return ascii === 'default' ? 'default-bot' : ascii;
  let hash = 2166136261;
  for (const char of trimmed) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return `bot-${(hash >>> 0).toString(36)}`;
}

const normalize = (value: string) => value.trim().replace(/^@/, '').toLocaleLowerCase();
const matchesMember = (member: BotGroupMemberInput, target: string) =>
  [member.profile, member.handle, member.display_name, member.member_id].some(
    (value) => normalize(value ?? '') === normalize(target)
  );

function paletteFor(color?: string) {
  const aliases: Record<string, string> = {
    teal: 'emerald-teal',
    green: 'emerald-teal',
    emerald: 'emerald-teal',
    cyan: 'cyan-blue',
    blue: 'cobalt-sky',
    purple: 'indigo-violet',
    violet: 'indigo-violet',
    indigo: 'indigo-violet',
    pink: 'rose-berry',
    rose: 'rose-berry',
    red: 'crimson-ruby',
    orange: 'amber-coral',
    coral: 'amber-coral',
    yellow: 'amber-gold',
    gold: 'amber-gold',
    gray: 'slate-silver',
    grey: 'slate-silver',
    silver: 'slate-silver',
    white: 'pearl-mist',
    brown: 'bronze-earth',
    aqua: 'cyber-aqua',
  };
  const name = color?.trim().toLowerCase() ?? '';
  return (
    botOrbPalettes.find((palette) => palette.name === (aliases[name] ?? name)) ?? botOrbPalettes[0]
  );
}

export function BotDraftCard({
  language,
  draft,
  controller: c,
  cardId,
  sessionId,
}: {
  language: BotLanguage;
  draft: BotDraft;
  controller: BotShellController;
  cardId?: string;
  sessionId?: string;
}) {
  const zh = language === 'zh';
  const initialName = draft.displayName?.trim() || draft.name?.trim() || '';
  const [displayName, setDisplayName] = useDraftField(cardId, 'displayName', initialName);
  const [editingName, setEditingName] = useState(false);
  const initialSlug = suggestSlug(draft.name?.trim() || initialName);
  const isEdited = editingName || displayName !== initialName;
  const slug = suggestSlug(
    displayName === initialName ? draft.name?.trim() || displayName : displayName
  );
  const description = draft.description?.trim();
  const soul = draft.soul;
  const persona = draft.shape?.trim().toLowerCase();
  const appearance = {
    ...(isObjectCompanionId(persona) && { persona }),
    ...(draft.color && { paletteName: paletteFor(draft.color).name }),
  };
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState('');
  const [attempted, setAttempted] = useState(false);
  const receipts = useContext(DraftConfirmationsContext);
  const durableSessionId = sessionId?.trim() || undefined;
  const fingerprintKey = useMemo(
    () => botDraftFingerprintKey(durableSessionId, draft),
    [durableSessionId, draft]
  );
  const receiptKeys = useMemo(() => [fingerprintKey, cardId] as const, [cardId, fingerprintKey]);
  const persistedReceipt = useMemo(() => {
    const fromContext = lookupDraftConfirmation(receipts?.confirmations, receiptKeys, 'bot');
    if (fromContext) return fromContext;
    if (!receipts && fingerprintKey) {
      return lookupDraftConfirmation(readBotDraftReceipts(), [fingerprintKey], 'bot');
    }
    return undefined;
  }, [fingerprintKey, receiptKeys, receipts]);
  const [localCreated, setCreated] = useState<{ profile: string | null; name: string } | null>(
    null
  );
  const [everSeenLive, setEverSeenLive] = useState(false);
  const localProfileKey = localCreated?.profile ? normalizeBotProfileKey(localCreated.profile) : '';
  const localSeenNow = Boolean(
    localProfileKey &&
    Array.isArray(c.allCards) &&
    c.allCards.some(
      (card) =>
        card.kind === 'direct' &&
        !card.sessionId &&
        normalizeBotProfileKey(card.profile) === localProfileKey
    )
  );
  useEffect(() => {
    if (localSeenNow && !everSeenLive) setEverSeenLive(true);
  }, [everSeenLive, localSeenNow]);

  const created = useMemo(
    () =>
      reconcileBotDraftCard({
        persistedReceipt,
        localCreated,
        everSeenLive,
        allCards: c.allCards,
        loading: c.loading,
        initialName,
        initialSlug,
        isEdited,
      }),
    [
      c.allCards,
      c.loading,
      everSeenLive,
      initialName,
      initialSlug,
      isEdited,
      localCreated,
      persistedReceipt,
    ]
  );
  const busy = pending;
  const rosterLoading = Boolean(c.loading);
  const catalog = c.modelState.catalog;
  const providers = catalog?.providers.filter((provider) => provider.available) ?? [];
  const models = providers.flatMap((provider) => provider.models);
  const draftModel = models.find(
    (option) =>
      option.model === draft.model && (!draft.provider || option.provider === draft.provider)
  );
  const defaultModel = [c.modelState.selection, catalog?.current].flatMap((fallback) =>
    fallback
      ? models.filter(
          (option) => option.provider === fallback.provider && option.model === fallback.model
        )
      : []
  )[0];
  const selectedModel = draftModel ?? defaultModel;
  // A transcript draft can render before the effect that starts its catalog request.
  const awaitingCatalog =
    c.modelState.loading || (Boolean(draft.model) && !catalog && !c.modelState.error);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pendingRef.current || awaitingCatalog || rosterLoading || !c.canCreateBot || created)
      return;
    setAttempted(true);
    if (!displayName.trim()) {
      setError(zh ? '请输入显示名称。' : 'Enter a display name.');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setError('');
    let actualProfile: string | null = slug;
    try {
      const success = await c.createBot(
        {
          name: slug,
          displayName: displayName.trim(),
          ...(description ? { description } : {}),
          ...(soul?.trim() ? { soul } : {}),
          ...(selectedModel
            ? { model: selectedModel.model, provider: selectedModel.provider }
            : {}),
          appearance,
        },
        {
          select: false,
          throwOnError: true,
          onCreated: (profile) => {
            actualProfile = profile;
          },
        }
      );
      if (success) {
        const confirmation = { profile: actualProfile, name: displayName.trim() };
        const persistKeys = fingerprintKey ? [fingerprintKey] : undefined;
        if (receipts) {
          receipts.confirm([cardId], { kind: 'bot', ...confirmation }, persistKeys);
        } else if (persistKeys) {
          saveBotDraftReceipt(persistKeys, { kind: 'bot', ...confirmation });
        }
        setCreated(confirmation);
      } else
        setError(
          zh
            ? '无法创建 Bot，请检查后重试。'
            : 'Could not create the Bot. Review your details and try again.'
        );
    } catch (cause) {
      const formatted = formatBotUserError(cause, language);
      setError(formatted);
      if (!isEdited && isBotAlreadyExistsError(cause, formatted)) {
        void c.refresh?.({ silent: true });
      }
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  const createdProfile = created && !created.removed ? created.profile : undefined;
  const [noConnectors, setNoConnectors] = useState(false);
  useEffect(() => {
    setNoConnectors(false);
    if (!createdProfile || readBotBackendConfig(createdProfile).engine !== 'oriaCore') return;
    let cancelled = false;
    void readBotConnectors(createdProfile)
      .then((connectors) => {
        if (!cancelled && connectors && !connectors.some((item) => item.enabled)) {
          setNoConnectors(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [createdProfile]);
  if (created)
    return (
      <section
        className="ncc-proposal-receipt"
        data-interactive-card="bot-draft"
        data-confirmed="true"
        data-removed={created.removed ? 'true' : undefined}
      >
        <span aria-hidden="true">✓</span>
        <span>{zh ? '已创建伙伴' : 'Teammate created'}</span>
        <span aria-hidden="true">·</span>
        <span className="ncc-receipt-name" title={created.name}>
          {created.name}
        </span>
        <span aria-hidden="true">·</span>
        {created.removed ? (
          <span>{zh ? '已移除' : 'Removed'}</span>
        ) : (
          <button type="button" onClick={() => c.selectProfile(created.profile)}>
            {zh ? '前往对话' : 'Open Chat'} <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
        {!created.removed && noConnectors ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{zh ? '此伙伴尚未连接外部服务' : 'No external services connected yet'}</span>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={() => openProfileConnectorsInSettings(created.profile)}>
              {zh ? '去设置' : 'Set up'}
            </button>
          </>
        ) : null}
      </section>
    );
  return (
    <section className="bot-interactive-card" data-interactive-card="bot-draft">
      <form className="bot-draft-form" onSubmit={(event) => void submit(event)} noValidate>
        <header className="bot-interactive-heading bot-identity-heading">
          <span className="ncc-card-icon-badge" aria-hidden="true">
            <BotOrbAppearanceContext.Provider
              value={resolveBotAppearance(slug || null, appearance)}
            >
              <BotOrb slug={slug || null} language={language} size="header" />
            </BotOrbAppearanceContext.Provider>
          </span>
          <div className="bot-identity-copy">
            {editingName || !displayName.trim() ? (
              <input
                className="bot-guided-title"
                aria-label={zh ? '显示名称' : 'Display name'}
                placeholder={zh ? '显示名称' : 'Display name'}
                value={displayName}
                autoFocus={editingName}
                disabled={busy}
                aria-invalid={(attempted && !displayName.trim()) || undefined}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setError('');
                }}
                onBlur={() => setEditingName(false)}
              />
            ) : (
              <div className="bot-identity-name">
                <h3>{displayName}</h3>
                <button
                  type="button"
                  aria-label={zh ? '微调名称' : 'Edit name'}
                  title={zh ? '微调名称' : 'Edit name'}
                  disabled={busy}
                  onClick={() => setEditingName(true)}
                >
                  <Pencil size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {slug && <span className="bot-identity-handle">@{slug}</span>}
            {description && <p>{description}</p>}
          </div>
        </header>
        {awaitingCatalog && (
          <p className="bot-interactive-hint" role="status">
            {zh ? '正在加载模型…' : 'Loading models…'}
          </p>
        )}
        {c.modelState.error && (
          <p className="bot-interactive-error" role="alert">
            {c.modelState.error}
          </p>
        )}
        {error && (
          <p className="bot-interactive-error" role="alert">
            {error}
          </p>
        )}
        <div className="bot-interactive-actions">
          <button
            type="submit"
            className="bot-interactive-primary"
            disabled={busy || awaitingCatalog || rosterLoading || !c.canCreateBot}
          >
            {busy ? (zh ? '正在创建…' : 'Creating…') : zh ? '确认创建' : 'Create Bot'}
          </button>
        </div>
      </form>
    </section>
  );
}

export function GroupDraftCard({
  language,
  draft,
  controller: c,
  cards,
  onOpenGroup,
  cardId,
  sessionId,
}: {
  language: BotLanguage;
  draft: GroupDraft;
  controller: BotGroupsController;
  cards: readonly BotCardView[];
  onOpenGroup?: (id: string) => void;
  cardId?: string;
  sessionId?: string;
}) {
  const zh = language === 'zh';
  const radioId = useId();
  const candidates = useMemo(() => groupCandidates(cards), [cards]);
  const [name, setName] = useDraftField(cardId, 'name', draft.name ?? '');
  const [selected, setSelected] = useDraftField<string[] | null>(cardId, 'members', null);
  const selectedIds =
    selected ??
    candidates
      .filter((member) => draft.members?.some((target) => matchesMember(member, target)))
      .slice(0, 6)
      .map((member) => member.member_id);
  const [routing, setRouting] = useDraftField<'lead' | 'everyone'>(
    cardId,
    'routing',
    draft.routing ?? 'lead'
  );
  const purpose = draft.purpose?.trim();
  const [chosenLead, setChosenLead] = useDraftField<string | null>(cardId, 'lead', null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState('');
  const receipts = useContext(DraftConfirmationsContext);
  const durableSessionId = sessionId?.trim() || undefined;
  const fingerprintKey = useMemo(
    () => groupDraftFingerprintKey(durableSessionId, draft),
    [durableSessionId, draft]
  );
  const receiptKeys = useMemo(() => [fingerprintKey, cardId] as const, [cardId, fingerprintKey]);
  const persistedReceipt = useMemo(() => {
    const fromContext = lookupDraftConfirmation(receipts?.confirmations, receiptKeys, 'group');
    if (fromContext) return fromContext;
    if (!receipts && fingerprintKey) {
      return lookupDraftConfirmation(readBotDraftReceipts(), [fingerprintKey], 'group');
    }
    return undefined;
  }, [fingerprintKey, receiptKeys, receipts]);
  const [localCreated, setCreated] = useState<{ id: string | null; name: string } | null>(null);
  const [everSeenLive, setEverSeenLive] = useState(false);
  const localGroupSeenNow = Boolean(
    localCreated?.id &&
    Array.isArray(c.groups) &&
    c.groups.some((room) => room.room_id === localCreated.id && !room.disbanded_at)
  );
  useEffect(() => {
    if (localGroupSeenNow && !everSeenLive) setEverSeenLive(true);
  }, [everSeenLive, localGroupSeenNow]);

  const isEdited = name !== (draft.name ?? '') || selected !== null || chosenLead !== null;
  const created = useMemo(
    () =>
      reconcileGroupDraftCard({
        persistedReceipt,
        localCreated,
        everSeenLive,
        groups: c.groups,
        available: c.available,
        loading: c.loading,
        draft,
        isEdited,
      }),
    [
      c.available,
      c.groups,
      c.loading,
      draft,
      everSeenLive,
      isEdited,
      localCreated,
      persistedReceipt,
    ]
  );
  const members = candidates
    .filter((member) => selectedIds.includes(member.member_id))
    .sort((a, b) => Number(b.profile === 'default') - Number(a.profile === 'default'));
  const lead =
    members.find((member) =>
      chosenLead !== null
        ? member.member_id === chosenLead
        : draft.lead && matchesMember(member, draft.lead)
    )?.member_id ??
    members.find((member) => member.profile === 'default')?.member_id ??
    members[0]?.member_id ??
    '';
  const served = c.capabilities?.seatable_profiles;
  const seatable = (member: BotGroupMemberInput) =>
    served == null
      ? undefined
      : served.some((profile) => normalize(profile) === normalize(member.profile || 'default'));
  const seatLabel = (member: BotGroupMemberInput) =>
    seatable(member) === undefined
      ? zh
        ? '可用状态未知'
        : 'Availability unknown'
      : seatable(member)
        ? zh
          ? '可加入'
          : 'Ready to join'
        : zh
          ? '尚未提供服务'
          : 'Not served';
  const busy = pending;
  const groupsLoading = Boolean(c.loading);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (
      pendingRef.current ||
      groupsLoading ||
      !c.available ||
      created ||
      !name.trim() ||
      members.length < 2 ||
      members.length > 6
    )
      return;
    pendingRef.current = true;
    setPending(true);
    setError('');
    let roomId: string | null = null;
    try {
      const success = await c.createGroupRoom(
        {
          name: name.trim(),
          members,
          routing,
          lead_member_id: routing === 'lead' ? lead : '',
          ...(purpose ? { purpose } : {}),
        },
        {
          select: false,
          onCreated: (room) => {
            roomId = room.room_id;
          },
        }
      );
      if (success) {
        const confirmation = { id: roomId, name: name.trim() };
        const persistKeys = fingerprintKey ? [fingerprintKey] : undefined;
        if (receipts) {
          receipts.confirm([cardId], { kind: 'group', ...confirmation }, persistKeys);
        } else if (persistKeys) {
          saveBotDraftReceipt(persistKeys, { kind: 'group', ...confirmation });
        }
        setCreated(confirmation);
      } else setError(zh ? '创建群聊失败，请重试。' : 'Group creation failed. Try again.');
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  if (created)
    return (
      <section
        className="ncc-proposal-receipt"
        data-interactive-card="group-draft"
        data-confirmed="true"
        data-removed={created.removed ? 'true' : undefined}
      >
        <span aria-hidden="true">✓</span>
        <span>{zh ? '已创建群聊' : 'Group created'}</span>
        <span aria-hidden="true">·</span>
        <span className="ncc-receipt-name" title={created.name}>
          {created.name}
        </span>
        <span aria-hidden="true">·</span>
        {created.removed ? (
          <span>{zh ? '已解散' : 'Disbanded'}</span>
        ) : (
          <button
            type="button"
            disabled={!created.id}
            onClick={() => {
              if (created.id) (onOpenGroup ?? c.selectGroup)(created.id);
            }}
          >
            {zh ? '进入群聊' : 'Open Group'} <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
      </section>
    );
  return (
    <section className="bot-interactive-card" data-interactive-card="group-draft">
      <form onSubmit={(event) => void submit(event)}>
        <fieldset className="bot-interactive-fields" disabled={busy}>
          <header className="bot-interactive-heading bot-guided-group-heading">
            <span className="ncc-card-icon-badge" aria-hidden="true">
              <Users size={16} strokeWidth={1.75} />
            </span>
            <div>
              <input
                className="bot-guided-title"
                aria-label={zh ? '群组名称' : 'Group name'}
                placeholder={zh ? '群组名称' : 'Group name'}
                maxLength={64}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              {purpose && <p>{purpose}</p>}
            </div>
          </header>
          <fieldset className="bot-guided-step">
            <legend>{zh ? '成员 · 选择 2–6 个 Bot' : 'Members · Choose 2–6 Bots'}</legend>
            <div className="bot-guided-pills">
              {candidates.map((member) => {
                const checked = selectedIds.includes(member.member_id);
                return (
                  <label
                    className="bot-guided-member-pill"
                    key={member.member_id}
                    data-selected={checked}
                    title={`@${member.handle} · ${seatLabel(member)}`}
                  >
                    <input
                      className="bot-interactive-sr-only"
                      type="checkbox"
                      aria-label={`${member.display_name} @${member.handle} · ${seatLabel(member)}`}
                      checked={checked}
                      disabled={members.length >= 6 && !checked}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selectedIds, member.member_id]
                            : selectedIds.filter((value) => value !== member.member_id)
                        )
                      }
                    />
                    <span aria-hidden="true">
                      <BotOrb
                        slug={member.profile === 'default' ? null : member.profile}
                        language={language}
                        size="mini"
                      />
                    </span>
                    {member.display_name}
                    {checked && <Check size={12} aria-hidden="true" />}
                  </label>
                );
              })}
            </div>
          </fieldset>
          {members.some((member) => seatable(member) === false) && (
            <p className="bot-interactive-hint" role="status">
              {zh
                ? '部分成员尚未由网关提供服务；获得服务后才能回复。'
                : 'Some members are not served by this gateway and cannot respond until their profiles are served.'}
            </p>
          )}
          <fieldset className="bot-guided-step">
            <legend id={`${radioId}-routing-title`}>{zh ? '路由模式' : 'Routing'}</legend>
            <div
              className="bot-guided-routing"
              role="radiogroup"
              aria-labelledby={`${radioId}-routing-title`}
            >
              <div className="bot-guided-option" data-selected={routing === 'lead'}>
                <label>
                  <input
                    className="bot-interactive-sr-only"
                    type="radio"
                    name={`${radioId}-routing`}
                    checked={routing === 'lead'}
                    onChange={() => setRouting('lead')}
                    aria-labelledby={`${radioId}-lead-title`}
                    aria-describedby={`${radioId}-lead-description`}
                  />
                  <strong id={`${radioId}-lead-title`}>
                    {zh ? 'A · 主管统筹路由' : 'A · Lead routes'}
                  </strong>
                  <span id={`${radioId}-lead-description`}>
                    {zh
                      ? '由主控角色按问题分配最合适的伙伴作答'
                      : 'Lead routes each request to the right teammate'}
                  </span>
                </label>
                {routing === 'lead' && members.length > 1 && (
                  <fieldset className="bot-guided-step bot-guided-leads">
                    <legend>{zh ? '主管' : 'Lead member'}</legend>
                    <div className="bot-guided-pills">
                      {members.map((member) => (
                        <label
                          className="bot-guided-lead-pill"
                          key={member.member_id}
                          data-selected={lead === member.member_id}
                        >
                          <input
                            className="bot-interactive-sr-only"
                            type="radio"
                            name={`${radioId}-lead`}
                            checked={lead === member.member_id}
                            onChange={() => setChosenLead(member.member_id)}
                          />
                          {member.display_name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>
              <div className="bot-guided-option" data-selected={routing === 'everyone'}>
                <label>
                  <input
                    className="bot-interactive-sr-only"
                    type="radio"
                    name={`${radioId}-routing`}
                    checked={routing === 'everyone'}
                    onChange={() => setRouting('everyone')}
                    aria-labelledby={`${radioId}-everyone-title`}
                    aria-describedby={`${radioId}-everyone-description`}
                  />
                  <strong id={`${radioId}-everyone-title`}>
                    {zh ? 'B · 全员自由接话' : 'B · Everyone can reply'}
                  </strong>
                  <span id={`${radioId}-everyone-description`}>
                    {zh ? '群内所有伙伴均可直接响应讨论' : 'Every teammate in the room can jump in'}
                  </span>
                </label>
              </div>
            </div>
          </fieldset>
        </fieldset>
        {error && (
          <p className="bot-interactive-error" role="alert">
            {error}
          </p>
        )}
        <div className="bot-interactive-actions">
          <button
            type="submit"
            className="bot-interactive-primary"
            disabled={
              busy ||
              groupsLoading ||
              !c.available ||
              !name.trim() ||
              members.length < 2 ||
              members.length > 6
            }
          >
            {busy ? (zh ? '正在创建…' : 'Creating…') : zh ? '创建群聊' : 'Create Group'}
          </button>
        </div>
      </form>
    </section>
  );
}

export function botApprovalExpiresAt(approval: BotApprovalRequest) {
  const expiresAt = approval.expiresAt;
  return expiresAt !== undefined && expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
}

export async function respondToBotApproval(
  approval: BotApprovalRequest,
  choice: ApprovalDecision,
  language: BotLanguage
) {
  const zh = language === 'zh';
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCoreRuntime;
  if (!api?.respondApproval)
    throw new Error(zh ? '审批服务不可用。' : 'Approval service is unavailable.');
  const expiresAt = botApprovalExpiresAt(approval);
  if (expiresAt === undefined || expiresAt > Date.now()) {
    const result = await api.respondApproval({
      sessionId: approval.sessionId,
      approvalId: approval.id,
      choice,
    });
    if (result.resolved > 0 && result.approvalId === approval.id) return null;
  }
  return zh
    ? '此审批已过期或未被处理，请刷新后重试。'
    : 'This approval expired or was not resolved. Refresh and try again.';
}

function approvalReceiptSummary(summary: string, zh: boolean) {
  const reasons: Record<string, string> = {
    'Read/search is outside the workspace.': '工作区外读取',
    'Execution policy requires approval for this file write.': '文件写入授权',
    'Execution policy requires approval for this command.': '终端命令授权',
  };
  let display = summary;
  if (zh) {
    for (const [reason, label] of Object.entries(reasons)) {
      display = display.replaceAll(reason, label);
    }
  }
  return display.replace(
    /\/(?:[^\s/"'`<>]+\/){2,}[^\s/"'`<>]+/gu,
    (path) => `…/${path.split('/').slice(-2).join('/')}`
  );
}

export function BotApprovalCard({
  language,
  approval,
  onResolved,
  onDecisionResolved,
  settled = false,
  receiptDecision,
  submitting = false,
  onSubmittingChange,
}: {
  language: BotLanguage;
  approval: BotApprovalRequest;
  onResolved?: (id: string) => void;
  onDecisionResolved?: (id: string, decision: ApprovalDecision) => void;
  receiptDecision?: ApprovalDecision;
  settled?: boolean;
  submitting?: boolean;
  onSubmittingChange?: (submitting: boolean) => void;
}) {
  const zh = language === 'zh';
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState('');
  const [resolved, setResolved] = useState<ApprovalDecision | null>(receiptDecision ?? null);
  const [, tick] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const identity = `${approval.sessionId}\0${approval.id}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const expiresAt = botApprovalExpiresAt(approval);
  const expired = expiresAt !== undefined && expiresAt <= Date.now();
  useEffect(() => {
    pendingRef.current = false;
    setPending(false);
    setError('');
    setResolved(receiptDecision ?? null);
  }, [identity, receiptDecision]);
  useEffect(() => {
    if (expiresAt === undefined || expiresAt <= Date.now()) return;
    const timer = window.setTimeout(
      () => tick((value) => value + 1),
      Math.min(expiresAt - Date.now(), 2_147_483_647)
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  const choices = (['once', 'session', 'always', 'deny'] as const).filter(
    (choice) => !approval.choices || approval.choices.includes(choice)
  );
  async function respond(choice: ApprovalDecision) {
    if (
      pendingRef.current ||
      submitting ||
      resolved ||
      settled ||
      !choices.includes(choice) ||
      (expiresAt !== undefined && expiresAt <= Date.now())
    )
      return;
    pendingRef.current = true;
    setPending(true);
    setError('');
    onSubmittingChange?.(true);
    try {
      const failure = await respondToBotApproval(approval, choice, language);
      if (identityRef.current !== identity) return;
      if (failure) {
        setError(failure);
      } else {
        setResolved(choice);
        onDecisionResolved?.(approval.id, choice);
        onResolved?.(approval.id);
      }
    } catch (cause) {
      if (identityRef.current === identity) setError(formatBotUserError(cause, language));
    } finally {
      if (identityRef.current === identity) {
        pendingRef.current = false;
        setPending(false);
      }
      onSubmittingChange?.(false);
    }
  }
  const status =
    resolved === 'deny'
      ? 'denied'
      : resolved === 'once'
        ? 'approved_once'
        : resolved === 'session'
          ? 'approved_session'
          : resolved === 'always'
            ? 'approved_always'
            : settled
              ? 'resolved'
              : expired
                ? 'expired'
                : 'pending';
  if (resolved || settled) {
    const receiptStatus = status === 'denied' ? 'denied' : resolved ? 'approved' : 'resolved';
    const label =
      status === 'denied'
        ? zh
          ? '已拒绝'
          : 'Denied'
        : status === 'approved_once'
          ? zh
            ? '已批准一次'
            : 'Allowed once'
          : status === 'approved_session'
            ? zh
              ? '已允许本次会话'
              : 'Allowed for session'
            : status === 'approved_always'
              ? zh
                ? '已始终允许'
                : 'Always allowed'
              : zh
                ? '已处理'
                : 'Resolved';
    return (
      <div
        className="bot-approval-receipt"
        data-interactive-card="approval"
        data-approval-receipt={receiptStatus}
        data-approval-status={status}
        data-confirmed={Boolean(resolved)}
        role="status"
        aria-live="polite"
        title={[approval.toolName, approval.summary].filter(Boolean).join(' · ')}
      >
        <span className="bot-approval-receipt-icon" aria-hidden="true">
          {receiptStatus === 'approved' ? '✓' : receiptStatus === 'denied' ? '✕' : '−'}
        </span>
        <span className="bot-approval-receipt-status">{label}</span>
        <span aria-hidden="true">·</span>
        <span className="bot-approval-receipt-summary">
          {approval.toolName && <span>{approval.toolName} · </span>}
          {approvalReceiptSummary(approval.summary, zh)}
        </span>
      </div>
    );
  }
  return (
    <div ref={cardRef} data-interactive-card="approval" data-confirmed={Boolean(resolved)}>
      <ApprovalCard
        language={language}
        title={
          approval.toolName
            ? `${zh ? '需要确认' : 'Approval required'} · ${approval.toolName}`
            : undefined
        }
        command={approval.summary}
        scrollExpandedCommand
        status={status}
        busy={pending || submitting}
        error={error}
        decisions={choices}
        onDecision={(choice) => void respond(choice)}
      />
    </div>
  );
}

export function BotTaskRecoveryCard({
  language,
  task,
  cards,
  onOpenBot,
}: {
  language: BotLanguage;
  task: BotTaskRecovery;
  cards: readonly BotCardView[];
  onOpenBot: (card: BotCardView) => void;
}) {
  return (
    <BotDelegationProgressPill
      language={language}
      tasks={[task]}
      cards={cards}
      onOpenBot={onOpenBot}
    />
  );
}

export function BotDelegationProgressPill({
  language,
  tasks,
  cards,
  onOpenBot,
  workspace,
}: {
  language: BotLanguage;
  tasks: readonly BotTaskRecovery[];
  cards: readonly BotCardView[];
  onOpenBot: (card: BotCardView) => void;
  workspace?: string | null;
}) {
  const zh = language === 'zh';
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const items = tasks.flatMap((task) =>
    (task.items?.length
      ? task.items
      : [
          {
            id: task.id,
            title: task.summary,
            target: task.target,
            status: task.status,
            result: task.result,
          },
        ]
    ).map((item) => ({
      ...item,
      key: `${task.sessionId}:${task.id}:${item.id}`,
      sessionId: task.sessionId,
    }))
  );
  const done = items.filter(
    (item) => item.status === 'recovered' || item.status === 'failed'
  ).length;
  const total = tasks.reduce(
    (sum, task) => sum + Math.max(task.totalCount ?? 0, task.items?.length || 1),
    0
  );
  const complete = total > 0 && done === total;
  const matchedBots = [
    ...new Map(
      items.flatMap((item) => {
        const bot = resolveTaskBotTarget(cards, item.target);
        return bot ? [[bot.id, bot] as const] : [];
      })
    ).values(),
  ];
  const statuses = zh
    ? { dispatched: '已派发', running: '执行中', recovered: '已回收', failed: '失败' }
    : { dispatched: 'Dispatched', running: 'Running', recovered: 'Recovered', failed: 'Failed' };
  if (!items.length) return null;
  return (
    <section
      className="bot-delegation-pill"
      data-interactive-card="task-recovery"
      data-task-status={
        complete
          ? items.some((item) => item.status === 'failed')
            ? 'failed'
            : 'recovered'
          : 'running'
      }
      data-settled={complete}
    >
      <button
        type="button"
        className="bot-delegation-toggle"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((value) => !value)}
      >
        {!complete && matchedBots.length > 0 ? (
          <span className="bot-delegation-orbs" aria-hidden="true">
            {matchedBots.slice(0, 3).map((bot) => (
              <BotOrb
                key={bot.id}
                slug={bot.profile}
                running={items.some(
                  (item) =>
                    !['recovered', 'failed'].includes(item.status) &&
                    resolveTaskBotTarget(cards, item.target)?.id === bot.id
                )}
                language={language}
                size="mini"
              />
            ))}
          </span>
        ) : (
          <span className="bot-delegation-indicator" aria-hidden="true">
            {complete ? <Check size={13} /> : <Users size={13} />}
          </span>
        )}
        <span className="bot-delegation-label" aria-live="polite" aria-atomic="true">
          {complete
            ? zh
              ? `已回收 ${total} 项委派结果 · 查看明细`
              : `Recovered ${total} delegated results · Details`
            : zh
              ? `正在协作 · ${done}/${total} 已完成`
              : `Collaborating · ${done}/${total} done`}
        </span>
        <ChevronDown className="bot-delegation-chevron" size={13} aria-hidden="true" />
      </button>
      <div id={detailsId} hidden={!expanded} className="bot-delegation-items">
        {expanded &&
          items.map((item) => {
            const matched = resolveTaskBotTarget(cards, item.target);
            return (
              <div key={item.key} className="bot-delegation-item">
                <div className="bot-delegation-item-heading">
                  <span className="bot-interactive-status" data-status={item.status}>
                    {statuses[item.status]}
                  </span>
                  {(matched || item.target) && (
                    <span className="bot-delegation-target">
                      {matched?.displayName ?? item.target}
                    </span>
                  )}
                  {matched && (
                    <button
                      type="button"
                      className="bot-delegation-open"
                      onClick={() => onOpenBot(matched)}
                    >
                      {zh ? '前往对话' : 'Open Bot'}
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <p className="bot-delegation-goal">{item.title}</p>
                {item.result && (
                  <div className="bot-delegation-result">
                    <BotMarkdown
                      text={
                        item.status === 'failed'
                          ? formatBotUserError(item.result, language)
                          : item.result
                      }
                      language={language}
                      sessionId={item.sessionId}
                      workspace={workspace}
                    />
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </section>
  );
}
