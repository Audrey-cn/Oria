import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import { readBridgeStatus } from '../../../shared/lib/bridgeRead';
import { OriaWorkbenchIcon } from '../../../shared/ui/OriaShellIcons';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { formatBotUserError } from '../model/botErrorFormatting';
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type DragEvent,
  type ReactNode,
} from 'react';
import { Inbox, PanelLeft, Plus, Search, Star } from 'lucide-react';
import { LocalAvatar, SidebarDock } from '../../../shared/ui';
import { isCliBackedDirectCard, readBotBackendConfig } from '../../../shared/lib/botBackendStorage';
import type { BotGroupsController } from '../hooks/useBotGroups';
import { botStrings } from '../model/strings';
import { botGroupMotionState } from '../model/botMotion';
import type {
  BotCardView,
  BotCreateInput,
  BotLanguage,
  BotModelState,
  BotScope,
} from '../model/types';
import { BotGatewayStatusContext, BotOrb, botGatewayLabel } from './BotOrb';
import { useBotCompanionStage } from './BotCompanionStageContext';
import { BotGroupCard } from './BotGroupSection';
import { BotGroupCreateModal } from './BotGroupCreateModal';
import { BotCreateModal } from './BotCreateModal';
import { BotGlassModal } from './BotGlassModal';
import { BotSearchModal } from './BotSearchModal';
import { ShellModeTabs } from './ShellModeTabs';
import './bot-sidebar-rail.css';

export interface BotListSidebarProps {
  language: BotLanguage;
  cards: readonly BotCardView[];
  selectedProfile: string | null | undefined;
  selectedCardId?: string;
  search: string;
  onSearch: (value: string) => void;
  onSelect: (profile: string | null) => void;
  onSelectBot?: (card: BotCardView) => void;
  scope?: BotScope;
  onScopeChange?: (scope: BotScope) => void;
  onCreate: (input: string | BotCreateInput) => Promise<boolean>;
  canCreate: boolean;
  creating: boolean;
  loading: boolean;
  modelState?: BotModelState;
  floatingWindowHeader?: boolean;
  onSwitchToWorkbench: () => void;
  onOpenSettings?: () => void;
  userAvatar?: string;
  userName?: string;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  listeningCardId?: string | null;
  groupsController?: BotGroupsController;
  memberCards?: readonly BotCardView[];
  onSelectGroup?: (id: string) => void;
  onDeleteBot?: (card: BotCardView) => Promise<boolean>;
  onDisbandGroup?: (id: string) => Promise<boolean>;
  /** Global inbox entry shown in the Bots heading (and the collapsed rail). */
  inboxCount?: number;
  inboxOpen?: boolean;
  onOpenInbox?: () => void;
}

type Section = 'groups' | 'bots';
type SidebarOrder = Record<Section, string[]>;
const ORDER_KEY = 'oria:bot-sidebar-order:v1';
const LEGACY_ORDER_KEY = 'newcc:bot-sidebar-order:v1';
const isChief = (card: BotCardView) =>
  card.kind === 'direct' && (card.profile === null || card.profile.toLowerCase() === 'default');
function loadOrder(): SidebarOrder {
  try {
    const value: unknown = JSON.parse(readMigratedStorageItem(ORDER_KEY, LEGACY_ORDER_KEY) || '{}');
    if (!value || typeof value !== 'object') return { groups: [], bots: [] };
    const raw = value as Partial<SidebarOrder>;
    const ids = (items: unknown) =>
      Array.isArray(items)
        ? [...new Set(items.filter((id): id is string => typeof id === 'string'))]
        : [];
    return { groups: ids(raw.groups), bots: ids(raw.bots) };
  } catch {
    return { groups: [], bots: [] };
  }
}
function applyOrder<T>(
  items: readonly T[],
  order: readonly string[],
  id: (item: T) => string
): T[] {
  const positions = new Map(order.map((key, index) => [key, index]));
  return [...items].sort(
    (a, b) =>
      (positions.get(id(a)) ?? Number.MAX_SAFE_INTEGER) -
      (positions.get(id(b)) ?? Number.MAX_SAFE_INTEGER)
  );
}
type MenuTarget = { kind: 'bot'; card: BotCardView } | { kind: 'group'; id: string; name: string };
type ContextMenu = MenuTarget & { left: number; top: number };

function useGatewayStatus(managed = false): string | undefined {
  const getBridge = () =>
    typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const [status, setStatus] = useState<string | undefined>(() => {
    if (managed) return undefined;
    const api = getBridge();
    return api?.getStatus || api?.onStatus ? 'unknown' : undefined;
  });
  useEffect(() => {
    if (managed) return;
    const controller = new AbortController();
    let active = true;
    let reading = false;
    let revision = 0;
    let subscribed: ReturnType<typeof getBridge>;
    let unsubscribe: (() => void) | void;
    const accept = (next: { state: string }) => {
      if (active) setStatus(typeof next?.state === 'string' ? next.state : 'unknown');
    };
    const cleanup = () => {
      try {
        unsubscribe?.();
      } catch {
        /* A partial bridge must not break unmount. */
      }
      unsubscribe = undefined;
    };
    const read = async () => {
      if (!active || reading) return;
      const api = getBridge();
      let readRevision = revision;
      if (subscribed !== api) {
        cleanup();
        subscribed = api;
        revision += 1;
        readRevision = revision;
        setStatus(api?.getStatus || api?.onStatus ? 'unknown' : undefined);
        try {
          unsubscribe = api?.onStatus?.((next) => {
            if (!active || subscribed !== api) return;
            revision += 1;
            accept(next);
          });
        } catch {
          /* Status reads still work with an older or partial preload. */
        }
      }
      if (!api?.getStatus) return;
      reading = true;
      try {
        const next = await readBridgeStatus(() => api.getStatus(), 6000, controller.signal);
        if (revision === readRevision) accept(next);
      } catch {
        if (active && revision === readRevision) setStatus('unknown');
      } finally {
        reading = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), 15_000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
      cleanup();
    };
  }, [managed]);
  return status;
}

/** One status subscription owns both the sidebar and selected conversation. */
export function BotGatewayStatusProvider({ children }: { children: ReactNode }) {
  const status = useGatewayStatus();
  return (
    <BotGatewayStatusContext.Provider value={status}>{children}</BotGatewayStatusContext.Provider>
  );
}

export function BotListSidebar({
  language,
  cards,
  selectedProfile,
  selectedCardId,
  search,
  onSearch,
  onSelect,
  onSelectBot,
  onCreate,
  canCreate,
  creating,
  loading,
  modelState,
  floatingWindowHeader = false,
  onSwitchToWorkbench,
  onOpenSettings,
  userAvatar,
  userName,
  collapsed = false,
  onCollapsedChange,
  listeningCardId,
  groupsController,
  memberCards = cards,
  onSelectGroup,
  onDeleteBot,
  onDisbandGroup,
  inboxCount = 0,
  inboxOpen = false,
  onOpenInbox,
}: BotListSidebarProps) {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const { flyingBotId, registerLeftOrb } = useBotCompanionStage();
  const t = botStrings(language);
  const zh = language === 'zh';
  const inheritedGatewayStatus = useContext(BotGatewayStatusContext);
  const localGatewayStatus = useGatewayStatus(inheritedGatewayStatus !== null);
  const gatewayStatus =
    inheritedGatewayStatus === null ? localGatewayStatus : inheritedGatewayStatus;
  const gatewayLabel = botGatewayLabel(gatewayStatus, language);
  const cliBridge = (
    window.electronAPI as
      | {
          cliAgentBot?: { run?: unknown; cancel?: unknown; onEvent?: unknown };
        }
      | undefined
  )?.cliAgentBot;
  const cliAvailable = [cliBridge?.run, cliBridge?.cancel, cliBridge?.onEvent].every(
    (method) => typeof method === 'function'
  );
  const cardGatewayStatus = (card: BotCardView) =>
    isCliBackedDirectCard(card)
      ? card.running || cliAvailable
        ? 'ready'
        : 'unavailable'
      : gatewayStatus;
  const settingsLabel = zh ? '设置 · ⌘,' : 'Settings · ⌘,';
  const displayUserName = userName?.trim() || 'User';
  const newLabel = zh ? '新建 Bot / 群聊' : 'New Bot / Group';
  const inboxLabel = zh ? '收件箱' : 'Inbox';
  const newGroupLabel = zh ? '新建群聊' : 'New Group';
  const remove = zh ? '删除 Bot' : 'Delete Bot';
  const disband = zh ? '解散群聊' : 'Disband Group';
  const [creationMenu, setCreationMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [createModal, setCreateModal] = useState<'bot' | 'group' | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [confirmation, setConfirmation] = useState<MenuTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [order, setOrder] = useState<SidebarOrder>(loadOrder);
  const dragging = useRef<{ section: Section; id: string } | null>(null);
  const [insertion, setInsertion] = useState<{
    section: Section;
    id: string;
    edge: 'before' | 'after';
  } | null>(null);
  const creationRef = useRef<HTMLDivElement>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const contextAnchorRef = useRef<HTMLButtonElement | null>(null);
  const bioId = useId();
  const [bio, setBio] = useState<{ id: string; left: number; top: number } | null>(null);
  const bioCard = collapsed && bio ? cards.find((card) => card.id === bio.id) : null;
  const bioGatewayLabel = bioCard ? botGatewayLabel(cardGatewayStatus(bioCard), language) : null;
  const bioError = bioCard?.motionState === 'error';
  const bioRunning =
    bioCard?.running ||
    bioCard?.motionState === 'thinking' ||
    bioCard?.motionState === 'executing' ||
    bioCard?.motionState === 'collaborating' ||
    bioCard?.motionState === 'overnight';
  const bioStatus = bioGatewayLabel
    ? bioCard && isCliBackedDirectCard(bioCard)
      ? zh
        ? 'CLI 桥接不可用'
        : 'CLI bridge unavailable'
      : bioGatewayLabel
    : bioError
      ? zh
        ? '出错'
        : 'Error'
      : bioRunning
        ? t.running
        : null;
  const allBots = applyOrder(
    [...cards]
      .filter((card) => card.kind === 'direct')
      .sort((a, b) => Number(isChief(b)) - Number(isChief(a))),
    order.bots,
    (card) => card.id
  );
  const groupEntries = applyOrder(
    [
      ...(groupsController?.groups ?? []).map((room) => ({
        id: `room:${room.room_id}`,
        room,
        card: null,
      })),
      ...cards
        .filter((card) => card.kind === 'group')
        .map((card) => ({ id: `card:${card.id}`, room: null, card })),
    ],
    order.groups,
    (entry) => entry.id
  );
  // Keep Chief permanently anchored in the top-left hero slot so selection
  // never shuffles the list or disorients spatial memory; other Bots and Groups
  // stay in their stable (user-draggable) order below.
  const chiefBot = allBots.find(isChief) ?? allBots[0];
  const heroBot = chiefBot;
  const listBots = allBots.filter((card) => card.id !== chiefBot?.id);
  const listGroupEntries = groupEntries;

  const closeSearch = useCallback(() => {
    onSearch('');
    setSearchOpen(false);
  }, [onSearch]);

  const openSearch = useCallback(() => {
    // Let an existing modal keep ownership of its focus trap and Escape key.
    const modalOpen = Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
      (modal) => !modal.closest('[inert], [hidden], [aria-hidden="true"]')
    );
    if (modalOpen) return;
    setCreationMenu(false);
    setContextMenu(null);
    setBio(null);
    onSearch('');
    setSearchOpen(true);
  }, [onSearch]);

  useLayoutEffect(() => {
    if (!isVisible) return;
    const toggleSearch = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('.bot-desktop-modal')) ||
        event.repeat ||
        event.isComposing ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        (event.key.toLowerCase() !== 'k' && event.code !== 'KeyK')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (searchOpen) closeSearch();
      else openSearch();
    };
    window.addEventListener('keydown', toggleSearch, true);
    return () => window.removeEventListener('keydown', toggleSearch, true);
  }, [isVisible, searchOpen, closeSearch, openSearch]);

  useEffect(() => {
    const dismiss = () => {
      setBio(null);
      setContextMenu(null);
      setCreationMenu(false);
    };
    window.addEventListener('resize', dismiss);
    return () => window.removeEventListener('resize', dismiss);
  }, []);
  useEffect(() => {
    setBio(null);
    setCreationMenu(false);
    setContextMenu(null);
  }, [collapsed]);
  useEffect(() => {
    if (!isVisible || (!creationMenu && !contextMenu)) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (creationRef.current?.contains(target) || contextRef.current?.contains(target)) return;
      setCreationMenu(false);
      setContextMenu(null);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setCreationMenu(false);
      setContextMenu(null);
      (contextMenu ? contextAnchorRef.current : newButtonRef.current)?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    const menu = contextMenu ? contextRef.current : creationRef.current;
    menu?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, [creationMenu, contextMenu, isVisible]);
  function showBio(card: BotCardView, button: HTMLButtonElement) {
    if (!collapsed) return;
    const rect = button.getBoundingClientRect();
    setBio({
      id: card.id,
      left: rect.right + 16,
      top: Math.max(12, Math.min(rect.top, window.innerHeight - 160)),
    });
  }
  function openContext(target: MenuTarget, left: number, top: number) {
    setCreationMenu(false);
    setBio(null);
    if (
      target.kind !== 'group' &&
      (target.card.kind !== 'direct' || target.card.sessionId || isChief(target.card))
    ) {
      setContextMenu(null);
      return;
    }
    setContextMenu({
      ...target,
      left: Math.max(8, Math.min(left, window.innerWidth - 190)),
      top: Math.max(8, Math.min(top, window.innerHeight - 110)),
    });
  }
  function dragProps(section: Section, id: string): ButtonHTMLAttributes<HTMLButtonElement> {
    const edge = (event: DragEvent<HTMLButtonElement>) =>
      event.clientY >
      event.currentTarget.getBoundingClientRect().top +
        event.currentTarget.getBoundingClientRect().height / 2
        ? 'after'
        : 'before';
    return {
      draggable: true,
      className:
        insertion?.section === section && insertion.id === id ? `bot-drop-${insertion.edge}` : '',
      onDragStart: (event) => {
        dragging.current = { section, id };
        event.dataTransfer?.setData('text/plain', id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        setBio(null);
        setContextMenu(null);
      },
      onDragOver: (event) => {
        if (dragging.current?.section !== section || dragging.current.id === id) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        setInsertion({ section, id, edge: edge(event) });
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInsertion(null);
      },
      onDrop: (event) => {
        event.preventDefault();
        const source = dragging.current;
        if (source?.section === section && source.id !== id) {
          const ids = (
            section === 'bots'
              ? allBots.map((card) => card.id)
              : groupEntries.map((entry) => entry.id)
          ).filter((key) => key !== source.id);
          ids.splice(ids.indexOf(id) + (edge(event) === 'after' ? 1 : 0), 0, source.id);
          const next = { ...order, [section]: ids };
          setOrder(next);
          try {
            writeMigratedStorageItem(ORDER_KEY, JSON.stringify(next), LEGACY_ORDER_KEY);
          } catch {
            /* Ordering remains usable when storage is unavailable. */
          }
        }
        dragging.current = null;
        setInsertion(null);
      },
      onDragEnd: () => {
        dragging.current = null;
        setInsertion(null);
      },
    };
  }
  function contextProps(target: MenuTarget): ButtonHTMLAttributes<HTMLButtonElement> {
    return {
      onContextMenu: (event) => {
        event.preventDefault();
        contextAnchorRef.current = event.currentTarget;
        openContext(target, event.clientX, event.clientY);
      },
      onKeyDown: (event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          contextAnchorRef.current = event.currentTarget;
          const rect = event.currentTarget.getBoundingClientRect();
          openContext(target, rect.right, rect.top);
        }
      },
    };
  }
  function menuKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)'
      ),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  function renderCard(card: BotCardView, section: Section, id: string, hero = false) {
    const cliBacked = isCliBackedDirectCard(card);
    const engine = cliBacked ? readBotBackendConfig(card.profile).engine : 'oriaCore';
    const status = cardGatewayStatus(card);
    const indicator =
      card.motionState === 'error' || status === 'crashed'
        ? 'error'
        : card.motionState === 'awaiting-approval'
          ? 'awaiting-approval'
          : card.unread
            ? 'unread'
            : null;
    const drag = dragProps(section, id);
    const context = contextProps({ kind: 'bot', card });
    const active =
      selectedCardId !== undefined ? card.id === selectedCardId : card.profile === selectedProfile;
    const showHeroLayout = hero && !collapsed;
    return (
      <button
        key={id}
        {...drag}
        {...context}
        type="button"
        aria-label={`${t.selectBot} ${card.displayName}`}
        aria-describedby={bioCard?.id === card.id ? bioId : undefined}
        onMouseEnter={(event) => showBio(card, event.currentTarget)}
        onMouseLeave={(event) => {
          if (document.activeElement !== event.currentTarget) setBio(null);
        }}
        onFocus={(event) => showBio(card, event.currentTarget)}
        onBlur={() => setBio(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setBio(null);
          context.onKeyDown?.(event);
        }}
        aria-current={active ? 'true' : undefined}
        onClick={() => (onSelectBot ? onSelectBot(card) : onSelect(card.profile))}
        className={`bot-card ${showHeroLayout ? 'bot-card--hero' : !collapsed ? 'bot-card--compact' : ''} ${drag.className || ''}`}
        data-bot-chief={isChief(card) || undefined}
        data-bot-primary={hero || undefined}
        data-companion-reach={showHeroLayout ? 'hero' : 'row'}
      >
        {isChief(card) && <Star size={9} aria-hidden="true" className="bot-chief-star" />}
        {indicator && (
          <span aria-hidden="true" className="bot-card-online" data-status={indicator} />
        )}
        <div
          ref={(el) => registerLeftOrb(card.id, el)}
          className="bot-card-orb-stage"
          style={{ visibility: flyingBotId === card.id ? 'hidden' : undefined }}
        >
          <BotOrb
            slug={card.sessionId ? card.id : card.profile}
            active={active}
            interactive={isVisible && showHeroLayout}
            running={card.running}
            motionState={card.motionState}
            listening={card.id === listeningCardId}
            language={language}
            gatewayStatus={status}
            size={showHeroLayout ? 'hero' : 'list'}
            showOriaPlanet={hero && isChief(card)}
          />
        </div>
        <span className="bot-card-copy" aria-hidden={collapsed}>
          <span className="bot-card-title">
            <span className="bot-card-name">
              {card.profile === null && card.displayName === 'Default' ? 'Oria' : card.displayName}
            </span>
            {engine !== 'oriaCore' && (
              <span className="bot-chief-badge">{engine === 'codex-cli' ? 'CLI' : 'Claude'}</span>
            )}
            {isChief(card) && (
              <span aria-hidden="true" className="bot-chief-badge">
                <Star size={9} />
                {zh ? '首席助理' : 'Chief'}
              </span>
            )}
          </span>
        </span>
      </button>
    );
  }
  async function confirmRemoval() {
    if (!confirmation || deleting) return;
    const captured = confirmation;
    setDeleting(true);
    setDeleteError('');
    try {
      const success =
        captured.kind === 'group'
          ? await onDisbandGroup?.(captured.id)
          : await onDeleteBot?.(captured.card);
      if (success) setConfirmation(null);
      else setDeleteError(zh ? '操作失败，请重试。' : 'This action failed. Try again.');
    } catch (error) {
      setDeleteError(formatBotUserError(error, language));
    } finally {
      setDeleting(false);
    }
  }
  const createControl = (
    <div className="bot-sidebar-create-anchor no-drag" ref={creationRef}>
      <button
        ref={newButtonRef}
        type="button"
        aria-label={newLabel}
        title={creationMenu ? undefined : newLabel}
        aria-haspopup="menu"
        aria-expanded={creationMenu}
        disabled={loading || (!canCreate && !groupsController?.available)}
        onClick={() => {
          setContextMenu(null);
          setCreationMenu((value) => !value);
        }}
        className="bot-new bot-section-action-btn no-drag"
      >
        <Plus size={16} aria-hidden="true" />
      </button>
      {creationMenu && (
        <div
          role="menu"
          aria-label={newLabel}
          className="bot-sidebar-menu bot-sidebar-new-menu"
          onKeyDown={menuKeys}
        >
          <button
            role="menuitem"
            type="button"
            disabled={!canCreate || creating}
            onClick={() => {
              newButtonRef.current?.focus();
              setCreationMenu(false);
              setCreateModal('bot');
            }}
          >
            {zh ? '新建 Bot' : 'New Bot'}
          </button>
          <button
            role="menuitem"
            type="button"
            disabled={!groupsController?.available || groupsController.creating}
            onClick={() => {
              newButtonRef.current?.focus();
              setCreationMenu(false);
              setCreateModal('group');
            }}
          >
            {newGroupLabel}
          </button>
        </div>
      )}
    </div>
  );
  const inboxControl = onOpenInbox && (
    <button
      type="button"
      data-bot-global-inbox
      aria-label={inboxLabel}
      title={inboxLabel}
      aria-expanded={inboxOpen}
      onClick={onOpenInbox}
      className="bot-sidebar-inbox bot-section-action-btn no-drag"
    >
      <Inbox size={16} aria-hidden="true" />
      {inboxCount > 0 && (
        <span className="bot-task-entry-badge" data-bot-task-badge aria-hidden="true">
          {inboxCount}
        </span>
      )}
    </button>
  );
  return (
    <aside aria-label={t.bots} className="bot-rail" data-collapsed={collapsed}>
      <div
        data-shell-sidebar-topbar
        className="bot-traffic-safe shell-sidebar-topbar draggable"
        data-floating-header={floatingWindowHeader}
        style={{ paddingLeft: !collapsed && floatingWindowHeader ? 98 : undefined }}
      >
        {!collapsed && (
          <div className="bot-sidebar-section-actions no-drag">
            <button
              type="button"
              className="bot-section-action-btn no-drag"
              aria-label={t.search}
              title={`${t.search} · ${/Mac|iP(ad|hone|od)/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'}`}
              aria-haspopup="dialog"
              aria-expanded={searchOpen}
              onClick={(event) => {
                event.currentTarget.focus();
                openSearch();
              }}
            >
              <Search size={16} aria-hidden="true" />
            </button>
            {inboxControl}
            {createControl}
            <button
              type="button"
              data-bot-sidebar-toggle
              aria-label={t.collapseSidebar}
              title={t.collapseSidebar}
              aria-expanded={true}
              onClick={() => onCollapsedChange?.(true)}
              className="bot-sidebar-toggle bot-sidebar-expanded-only bot-icon-button no-drag"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {searchOpen && (
        <BotSearchModal
          language={language}
          cards={[...allBots, ...cards.filter((card) => card.kind === 'group')]}
          groups={groupsController?.groups ?? []}
          query={search}
          onQueryChange={onSearch}
          onSelectBot={(card) => (onSelectBot ? onSelectBot(card) : onSelect(card.profile))}
          onSelectGroup={(id) => (onSelectGroup ?? groupsController?.selectGroup)?.(id)}
          onClose={closeSearch}
        />
      )}
      <BotGatewayStatusContext.Provider value={gatewayStatus}>
        <nav
          aria-label={t.bots}
          aria-busy={loading}
          className="bot-list scrollbar-auto-hide"
          onScroll={() => {
            setBio(null);
            setContextMenu(null);
          }}
        >
          {loading && !allBots.length && !groupEntries.length && (
            <p role="status" className="bot-list-note">
              {t.loading}
            </p>
          )}
          {!collapsed && groupsController?.error && !groupsController.activeGroupId && (
            <p role="alert" className="bot-error">
              {groupsController.error}
            </p>
          )}
          {heroBot && (
            <div className="bot-hero-spotlight-slot">
              {renderCard(heroBot, 'bots', heroBot.id, true)}
            </div>
          )}
          {heroBot && (
            <span aria-hidden="true" className="bot-chief-divider" data-bot-chief-divider />
          )}
          {(listGroupEntries.length > 0 || listBots.length > 0) && (
            <div className="bot-sidebar-section" data-bot-unified-list>
              {listGroupEntries.map((entry) =>
                entry.card ? (
                  renderCard(entry.card, 'groups', entry.id)
                ) : (
                  <div key={entry.id} className="bot-list-item-anchor">
                    <BotGroupCard
                      language={language}
                      room={entry.room!}
                      active={entry.room!.room_id === groupsController?.activeGroupId}
                      collapsed={collapsed}
                      motionState={
                        entry.room!.room_id === groupsController?.activeGroupId
                          ? botGroupMotionState(
                              groupsController.state,
                              groupsController.error,
                              groupsController.sending
                            )
                          : botGroupMotionState(
                              groupsController?.roomStates?.[entry.room!.room_id]?.state,
                              groupsController?.roomStates?.[entry.room!.room_id]?.error,
                              groupsController?.roomStates?.[entry.room!.room_id]?.sending
                            )
                      }
                      onSelect={() =>
                        (onSelectGroup ?? groupsController!.selectGroup)(entry.room!.room_id)
                      }
                      buttonProps={{
                        ...dragProps('groups', entry.id),
                        ...contextProps({
                          kind: 'group',
                          id: entry.room!.room_id,
                          name: entry.room!.name,
                        }),
                        title: gatewayLabel ?? undefined,
                      }}
                    />
                  </div>
                )
              )}

              {listBots.map((card) => renderCard(card, 'bots', card.id))}
            </div>
          )}
          {!loading && !allBots.length && !groupEntries.length && (
            <p className="bot-list-note">{t.noPreview}</p>
          )}
        </nav>
      </BotGatewayStatusContext.Provider>
      {contextMenu && (
        <div
          ref={contextRef}
          role="menu"
          aria-label={
            contextMenu.kind === 'group' ? contextMenu.name : contextMenu.card.displayName
          }
          className="bot-sidebar-menu bot-sidebar-context-menu"
          style={{ left: contextMenu.left, top: contextMenu.top }}
          onKeyDown={menuKeys}
        >
          {(contextMenu.kind === 'group' ||
            (contextMenu.card.kind === 'direct' &&
              !contextMenu.card.sessionId &&
              !isChief(contextMenu.card))) && (
            <button
              role="menuitem"
              type="button"
              className="bot-sidebar-menu-danger"
              disabled={contextMenu.kind === 'group' ? !onDisbandGroup : !onDeleteBot}
              onClick={() => {
                contextAnchorRef.current?.focus();
                setConfirmation(contextMenu);
                setDeleteError('');
                setContextMenu(null);
              }}
            >
              {contextMenu.kind === 'group' ? disband : remove}
            </button>
          )}
        </div>
      )}
      {confirmation && (
        <BotGlassModal
          title={confirmation.kind === 'group' ? disband : remove}
          role="alertdialog"
          onClose={() => setConfirmation(null)}
          busy={deleting}
        >
          <p className="bot-sidebar-confirm-copy">
            {confirmation.kind === 'group'
              ? zh
                ? `确定解散“${confirmation.name}”？群聊将停止运行。`
                : `Disband “${confirmation.name}”? The group will stop running.`
              : zh
                ? `确定删除“${confirmation.card.displayName}”？此操作无法撤销。`
                : `Delete “${confirmation.card.displayName}”? This cannot be undone.`}
          </p>
          {deleteError && (
            <p role="alert" className="bot-error">
              {deleteError}
            </p>
          )}
          <div className="bot-group-modal-actions">
            <button type="button" disabled={deleting} onClick={() => setConfirmation(null)}>
              {t.cancel}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => {
                void confirmRemoval();
              }}
            >
              {deleting ? t.loading : confirmation.kind === 'group' ? disband : remove}
            </button>
          </div>
        </BotGlassModal>
      )}
      {createModal === 'bot' && (
        <BotCreateModal
          language={language}
          onClose={() => setCreateModal(null)}
          onCreate={onCreate}
          creating={creating}
          modelState={modelState}
        />
      )}
      {createModal === 'group' && groupsController && (
        <BotGroupCreateModal
          language={language}
          controller={groupsController}
          cards={memberCards}
          onClose={() => setCreateModal(null)}
        />
      )}
      {bioCard && bio && (
        <div
          id={bioId}
          role="tooltip"
          className="bot-bio-card"
          style={{ left: bio.left, top: bio.top }}
        >
          <div className="bot-bio-title">
            <strong>
              {isChief(bioCard) && bioCard.displayName === 'Default' ? 'Oria' : bioCard.displayName}
            </strong>
            {isChief(bioCard) && (
              <span aria-hidden="true" className="bot-chief-badge">
                <Star size={9} />
                {zh ? '首席' : 'Chief'}
              </span>
            )}
          </div>
          {bioStatus && (
            <div
              className="bot-bio-status"
              data-running={!bioGatewayLabel && !bioError && bioRunning}
            >
              <span
                aria-hidden="true"
                style={
                  bioGatewayLabel || bioError
                    ? { background: 'var(--oria-text-muted-bot, #94a3b8)', boxShadow: 'none' }
                    : undefined
                }
              />
              {bioStatus}
            </div>
          )}
          <p>{bioCard.subtitle || t.noPreview}</p>
        </div>
      )}
      <SidebarDock
        collapsed={collapsed}
        collapsedModeToggle={
          <div className="bot-rail-collapsed-tools" data-bot-collapsed-tools>
            {inboxControl}
            {createControl}
            <button
              type="button"
              data-shell-mode-toggle="workbench"
              aria-label={t.workbench}
              title={t.workbench}
              onClick={onSwitchToWorkbench}
              className="bot-workbench-button no-drag"
            >
              <OriaWorkbenchIcon size={16} />
            </button>
            <span aria-hidden="true" className="bot-rail-dock-divider" />
          </div>
        }
      >
        <div className="shell-dock-user-row">
          <button
            type="button"
            className={collapsed ? 'shell-avatar-button no-drag' : 'shell-dock-user-button no-drag'}
            title={collapsed ? settingsLabel : undefined}
            aria-label={collapsed ? settingsLabel : `${displayUserName} · ${settingsLabel}`}
            onClick={onOpenSettings}
          >
            <LocalAvatar
              value={userAvatar}
              displayName={displayUserName}
              className="shell-avatar-image"
              alt={displayUserName}
            />
            <span
              className="shell-dock-user-name bot-sidebar-expanded-only"
              aria-hidden={collapsed}
            >
              {displayUserName}
            </span>
          </button>
          {!collapsed && (
            <ShellModeTabs
              mode="bots"
              language={language}
              onSelect={(mode) => {
                if (mode === 'workbench') onSwitchToWorkbench();
              }}
            />
          )}
        </div>
      </SidebarDock>
    </aside>
  );
}
