/**
 * Heavy plugin rendering components: PluginCard, HeroRail, FeaturedPluginList, etc.
 * Extracted from shared.tsx to keep that file under the 600-line target.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Power,
  Share2,
  Copy,
  Pencil,
  Ban,
  Trash2,
  Puzzle,
} from 'lucide-react';
import type { CodexPluginCardView, CodexPluginHeroSlideView } from './plugin-page-types';
import type { PluginPanelCopy } from './shared';
import {
  getPluginPanelCopy,
  PAGE_BUTTON_CLASSES,
  ICON_BUTTON_CLASSES,
  pluginMenuActionTone,
  pluginMenuActionSeparated,
  pluginMenuItemClasses,
} from './shared';
import { useDismissableLayer, useMenuListFocus, PluginLogo, IconTile } from './plugin-layout';

// ─── Plugin Menu Action Icon ───

export function PluginMenuActionIcon({ action }: { action: string }) {
  if (action === 'Share') return <Share2 size={15} />;
  if (action === 'Copy link') return <Copy size={15} />;
  if (action === 'Edit') return <Pencil size={15} />;
  if (action === 'Disable') return <Ban size={15} />;
  if (action === 'Enable') return <Power size={15} />;
  if (action === 'Install') return <Plus size={15} />;
  if (action === 'Uninstall') return <Trash2 size={15} />;
  if (action === 'Try it now' || action === 'Try in chat') return <ExternalLink size={15} />;
  if (action === 'Open parent plugin') return <Puzzle size={15} />;
  return <ExternalLink size={15} />;
}

// ─── Compact Featured Plugins ───

export function FeaturedPluginList({
  cards,
  installingPluginId,
  onSelectCard,
  onInstall,
  onEnable,
  onTryInChat,
  labels,
}: {
  cards: CodexPluginCardView[];
  installingPluginId: string | null;
  onSelectCard: (card: CodexPluginCardView) => void;
  onInstall: (pluginId: string) => void;
  onEnable: (plugin: {
    id: string;
    title: string;
    description?: string;
    enabled?: boolean;
  }) => void;
  onTryInChat: (plugin: { id: string; title: string; description?: string }) => void;
  labels?: Pick<PluginPanelCopy, 'featured' | 'install' | 'installing' | 'enable' | 'tryInChat'>;
}) {
  const copy = labels ?? getPluginPanelCopy();
  return (
    <section data-codex-plugin-featured className="flex flex-col gap-4">
      <div className="border-b border-border-subtle pb-2.5">
        <h2 className="text-[18px] font-medium leading-6 text-text-100">{copy.featured}</h2>
      </div>
      <div className="grid gap-x-10 gap-y-1 md:grid-cols-2">
        {cards.map((card) => (
          <FeaturedPluginRow
            key={card.id}
            card={card}
            installing={installingPluginId === card.id}
            onSelect={() => onSelectCard(card)}
            onInstall={() => onInstall(card.id)}
            onEnable={() => onEnable(card)}
            onTryInChat={() => onTryInChat(card)}
            labels={copy}
          />
        ))}
      </div>
    </section>
  );
}

function FeaturedPluginRow({
  card,
  installing,
  onSelect,
  onInstall,
  onEnable,
  onTryInChat,
  labels,
}: {
  card: CodexPluginCardView;
  installing: boolean;
  onSelect: () => void;
  onInstall: () => void;
  onEnable: () => void;
  onTryInChat: () => void;
  labels: Pick<PluginPanelCopy, 'install' | 'installing' | 'enable' | 'tryInChat'>;
}) {
  const actionLabel =
    card.primaryAction === 'Install'
      ? installing
        ? labels.installing
        : labels.install
      : card.primaryAction === 'Enable'
        ? labels.enable
        : labels.tryInChat;

  return (
    <div
      data-codex-plugin-featured-row
      className="group flex min-h-[68px] items-center gap-3 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-control-hover"
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <PluginLogo icon={card.icon} large />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-medium leading-5 text-text-100">
            {card.title}
          </div>
          <p className="mt-0.5 truncate text-[14px] leading-5 text-text-500">{card.description}</p>
        </div>
      </button>
      {card.primaryAction === 'Install' ? (
        <button
          type="button"
          onClick={onInstall}
          disabled={installing}
          aria-label={`${actionLabel} ${card.title}`}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-control text-text-100 transition-colors hover:bg-control-hover disabled:opacity-50"
        >
          <Plus size={20} />
        </button>
      ) : card.primaryAction === 'Enable' ? (
        <button
          type="button"
          onClick={onEnable}
          aria-label={`${actionLabel} ${card.title}`}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-control text-text-100 transition-colors hover:bg-control-hover"
        >
          <Power size={16} />
        </button>
      ) : (
        <button
          type="button"
          onClick={onTryInChat}
          aria-label={`${actionLabel}: ${card.title}`}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          <Check size={20} strokeWidth={1.8} />
        </button>
      )}
    </div>
  );
}

// ─── Hero Rail ───

export function HeroRail({
  cards,
  installingPluginId,
  onCreatePlugin,
  onSelectCard,
  onInstall,
  onEnable,
  onTryInChat,
  labels,
}: {
  cards: CodexPluginCardView[];
  installingPluginId: string | null;
  onCreatePlugin: () => void;
  onSelectCard: (card: CodexPluginCardView) => void;
  onInstall: (pluginId: string) => void;
  onEnable: (plugin: {
    id: string;
    title: string;
    description?: string;
    enabled?: boolean;
  }) => void;
  onTryInChat: (plugin: { id: string; title: string; description?: string }) => void;
  labels?: {
    tryInChat: string;
    install: string;
    installing?: string;
    enable: string;
    createPlugin: string;
    workflowPrompt?: string;
    language?: string;
  };
}) {
  const slides = useMemo<CodexPluginHeroSlideView[]>(() => {
    const pluginSlides = cards.slice(0, 6).map((plugin) => ({
      kind: 'plugin' as const,
      id: plugin.id,
      plugin,
    }));
    return pluginSlides.length > 0
      ? pluginSlides
      : [{ kind: 'create-plugin', id: 'create-plugin' }];
  }, [cards]);
  const [activeIndex, setActiveIndex] = useState(0);
  const activeSlide = slides[Math.min(activeIndex, slides.length - 1)] ?? slides[0];
  const copy = labels ?? {
    tryInChat: 'Try in chat',
    install: 'Install',
    installing: 'Installing',
    enable: 'Enable',
    createPlugin: 'Create plugin',
    workflowPrompt: 'Have a workflow in mind?',
    language: 'en',
  };

  useEffect(() => {
    if (slides.length <= 1) return undefined;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setActiveIndex((index) => (index + 1) % slides.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [slides.length]);

  useEffect(() => {
    if (activeIndex >= slides.length) setActiveIndex(0);
  }, [activeIndex, slides.length]);

  return (
    <section
      data-codex-plugin-hero
      aria-roledescription="carousel"
      className="relative isolate flex h-[238px] overflow-hidden rounded-xl border border-border-subtle bg-bg-100 shadow-control"
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(135deg,hsl(221_66%_80%),hsl(251_72%_90%)_55%,hsl(226_74%_86%))]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 opacity-70 [background:linear-gradient(115deg,rgba(255,255,255,0.72)_0%,rgba(255,255,255,0.22)_24%,transparent_44%),linear-gradient(310deg,transparent_0%,rgba(255,255,255,0.34)_58%,rgba(255,255,255,0.68)_100%)]"
      />
      <div className="relative grid h-full w-full place-items-center px-6 py-5 md:px-8">
        <HeroSlideContent
          slide={activeSlide}
          installing={
            activeSlide?.kind === 'plugin' && installingPluginId === activeSlide.plugin.id
          }
          labels={copy}
          onCreatePlugin={onCreatePlugin}
          onSelectCard={onSelectCard}
          onInstall={onInstall}
          onEnable={onEnable}
          onTryInChat={onTryInChat}
        />

        {slides.length > 0 && (
          <div
            data-codex-plugin-hero-pagination
            className="absolute right-4 top-1/2 hidden -translate-y-1/2 flex-col gap-1.5 md:flex"
          >
            {slides.map((slide, index) => (
              <button
                key={slide.id}
                type="button"
                aria-label={`Show hero slide ${index + 1}`}
                aria-current={activeIndex === index ? 'true' : undefined}
                data-codex-plugin-hero-dot={slide.kind}
                onClick={() => setActiveIndex(index)}
                className={`h-1.5 w-1.5 rounded-full transition-colors ${
                  activeIndex === index ? 'bg-text-100' : 'bg-text-500/45 hover:bg-text-400'
                }`}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function HeroSlideContent({
  slide,
  installing,
  labels,
  onCreatePlugin,
  onSelectCard,
  onInstall,
  onEnable,
  onTryInChat,
}: {
  slide: CodexPluginHeroSlideView | undefined;
  installing: boolean;
  labels: {
    tryInChat: string;
    install: string;
    installing?: string;
    enable: string;
    createPlugin: string;
    workflowPrompt?: string;
    language?: string;
  };
  onCreatePlugin: () => void;
  onSelectCard: (card: CodexPluginCardView) => void;
  onInstall: (pluginId: string) => void;
  onEnable: (plugin: {
    id: string;
    title: string;
    description?: string;
    enabled?: boolean;
  }) => void;
  onTryInChat: (plugin: { id: string; title: string; description?: string }) => void;
}) {
  if (!slide || slide.kind === 'create-plugin') {
    return (
      <div
        data-codex-plugin-hero-slide="create-plugin"
        className="flex min-w-0 flex-col items-center gap-10 text-center"
      >
        <div className="max-w-[390px] rounded-xl border border-border-default bg-panel-elevated px-4 py-2.5 text-[16px] font-medium leading-5 text-text-100 shadow-control">
          {labels.workflowPrompt ?? 'Have a workflow in mind?'}
        </div>
        <button
          type="button"
          onClick={onCreatePlugin}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-text-100 px-4 text-[14px] font-medium [color:hsl(var(--app-bg))] shadow-control transition-colors hover:bg-text-200"
        >
          <Plus size={16} />
          <span>{labels.createPlugin}</span>
        </button>
      </div>
    );
  }

  const plugin = slide.plugin;
  const description = heroPromptForPlugin(plugin, labels.language);
  const action =
    plugin.primaryAction === 'Install'
      ? () => onInstall(plugin.id)
      : plugin.primaryAction === 'Enable'
        ? () => onEnable(plugin)
        : () =>
            onTryInChat({
              id: plugin.id,
              title: plugin.title,
              description: plugin.description,
            });
  const actionLabel =
    plugin.primaryAction === 'Install'
      ? installing
        ? (labels.installing ?? 'Installing')
        : labels.install
      : plugin.primaryAction === 'Enable'
        ? labels.enable
        : labels.tryInChat;

  return (
    <div
      data-codex-plugin-hero-slide="plugin"
      className="flex min-w-0 flex-col items-center gap-10 text-center"
    >
      <button
        type="button"
        onClick={() => onSelectCard(plugin)}
        className="flex max-w-[470px] items-center gap-2 rounded-xl border border-border-default bg-panel-elevated px-4 py-2.5 text-left text-[16px] font-medium leading-5 text-text-100 shadow-control transition hover:bg-control-hover"
      >
        <PluginLogo icon={plugin.icon} small />
        <span className="shrink-0 text-success">{plugin.title}</span>
        <span className="min-w-0 truncate">{description}</span>
      </button>
      <button
        type="button"
        onClick={action}
        disabled={installing}
        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-text-100 px-4 text-[14px] font-medium [color:hsl(var(--app-bg))] shadow-control transition-colors hover:bg-text-200 disabled:opacity-60"
      >
        {plugin.primaryAction === 'Install' ? <Plus size={18} /> : <MessageCircle size={18} />}
        <span>{actionLabel}</span>
      </button>
    </div>
  );
}

function heroPromptForPlugin(plugin: CodexPluginCardView, language?: string) {
  const copy = getPluginPanelCopy(language);
  const normalized = plugin.title.toLowerCase();
  if (normalized.includes('github')) {
    return copy.heroGithubPrompt;
  }
  if (normalized.includes('chrome') || normalized.includes('browser')) {
    return copy.heroBrowserPrompt;
  }
  if (normalized.includes('spreadsheet')) {
    return copy.heroSpreadsheetPrompt;
  }
  if (normalized.includes('presentation')) {
    return copy.heroPresentationPrompt;
  }
  if (normalized.includes('slack')) {
    return copy.heroSlackPrompt;
  }
  if (normalized.includes('notion')) {
    return copy.heroNotionPrompt;
  }
  if (normalized.includes('computer')) {
    return copy.heroComputerPrompt;
  }
  return plugin.description;
}

// ─── Plugin Card ───

export function PluginCard({
  card,
  installing,
  onSelect,
  onInstall,
  onEnable,
  onTryInChat,
  onMenuAction,
}: {
  card: CodexPluginCardView;
  installing: boolean;
  onSelect: () => void;
  onInstall: () => void;
  onEnable: () => void;
  onTryInChat: () => void;
  onMenuAction: (action: string) => void;
}) {
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const closeActions = useCallback(() => setIsActionsOpen(false), []);
  useDismissableLayer(isActionsOpen, closeActions, actionsRef);
  useMenuListFocus(isActionsOpen, closeActions, actionsRef);

  return (
    <article
      data-codex-plugin-card
      role="button"
      tabIndex={0}
      aria-label={card.title}
      onClick={(event) => {
        if (!isCardInteractiveTarget(event.target, event.currentTarget)) onSelect();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (isCardInteractiveTarget(event.target, event.currentTarget)) return;
        event.preventDefault();
        onSelect();
      }}
      className="group flex min-h-[112px] min-w-0 flex-col justify-between rounded-lg border border-border-subtle bg-bg-100 p-3.5 shadow-control transition-colors hover:border-border-strong"
    >
      <button type="button" onClick={onSelect} className="min-w-0 text-left">
        <div className="flex items-start gap-3">
          <IconTile tone={card.installed ? 'neutral' : 'accent'}>
            <PluginLogo icon={card.icon} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-[15px] font-semibold text-text-100">{card.title}</h3>
              <span className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
                {card.statusLabel}
              </span>
            </div>
            <p className="mt-1 line-clamp-1 text-sm leading-5 text-text-400">{card.description}</p>
          </div>
        </div>
      </button>

      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="truncate text-xs text-text-500">{card.developer}</span>
        <div className="flex items-center gap-1.5">
          {card.primaryAction === 'Install' ? (
            <button
              type="button"
              onClick={onInstall}
              disabled={installing}
              className={PAGE_BUTTON_CLASSES}
            >
              <Plus size={16} />
              <span>{installing ? 'Installing' : 'Install'}</span>
            </button>
          ) : card.primaryAction === 'Enable' ? (
            <button type="button" onClick={onEnable} className={PAGE_BUTTON_CLASSES}>
              <Power size={16} />
              <span>Enable</span>
            </button>
          ) : (
            <button type="button" onClick={onTryInChat} className={PAGE_BUTTON_CLASSES}>
              <ExternalLink size={16} />
              <span>Try in chat</span>
            </button>
          )}
          <div ref={actionsRef} className="relative">
            <button
              type="button"
              aria-label={`${card.title} actions`}
              aria-haspopup="menu"
              aria-expanded={isActionsOpen}
              onClick={() => setIsActionsOpen((value) => !value)}
              className={ICON_BUTTON_CLASSES}
            >
              <MoreHorizontal size={16} />
            </button>
            <div
              data-codex-card-actions-menu
              role="menu"
              className={`absolute right-0 top-9 z-10 min-w-[150px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
                isActionsOpen ? '' : 'hidden'
              }`}
            >
              {card.menuActions.map((action, index) => (
                <button
                  key={action}
                  type="button"
                  role="menuitem"
                  data-codex-card-action={action}
                  data-codex-menu-tone={pluginMenuActionTone(action)}
                  data-codex-menu-separated={
                    pluginMenuActionSeparated(action, card.menuActions[index - 1])
                      ? 'true'
                      : undefined
                  }
                  onClick={() => {
                    setIsActionsOpen(false);
                    onMenuAction(action);
                  }}
                  className={pluginMenuItemClasses(action, card.menuActions[index - 1])}
                >
                  <PluginMenuActionIcon action={action} />
                  <span>{action}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}

export function isCardInteractiveTarget(target: EventTarget | null, currentTarget: HTMLElement) {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest(
    'button,a,input,select,textarea,[data-plugin-card-interactive]'
  );
  return interactive != null && currentTarget.contains(interactive);
}
