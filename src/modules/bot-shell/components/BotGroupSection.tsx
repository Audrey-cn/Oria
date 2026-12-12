import { useEffect, useId, useState, type ButtonHTMLAttributes } from 'react';
import { Users } from 'lucide-react';
import type { BotGroupsController } from '../hooks/useBotGroups';
import type { BotGroupRoom } from '../model/groupTypes';
import type { BotCardView, BotLanguage, BotScope } from '../model/types';
import { BotOrb } from './BotOrb';
import { botGroupMotionState, type BotMotionState } from '../model/botMotion';

export function BotGroupAvatar({
  room,
  language,
  motionState,
  variant,
}: {
  room: BotGroupRoom;
  language: BotLanguage;
  motionState?: BotMotionState;
  variant?: 'header' | 'hero';
}) {
  const members = room.members.slice(0, 3);
  const orbSize = variant === 'hero' ? 'list' : 'mini';
  return (
    <span
      aria-hidden="true"
      className={`bot-group-avatar${variant ? ` bot-group-avatar--${variant}` : ''}`}
      data-bot-group-avatar
      data-member-count={members.length}
    >
      {members.length ? (
        members.map((member, index) => (
          <span key={member.member_id ?? index} className="bot-group-avatar-disc">
            <BotOrb
              slug={!member.profile || member.profile === 'default' ? null : member.profile}
              size={orbSize}
              language={language}
              motionState={motionState}
            />
          </span>
        ))
      ) : (
        <span className="bot-group-avatar-disc">
          <Users size="56%" strokeWidth={1.7} />
        </span>
      )}
    </span>
  );
}

export function BotGroupCard({
  language,
  room,
  active,
  collapsed,
  hero = false,
  onSelect,
  buttonProps,
  motionState,
}: {
  language: BotLanguage;
  room: BotGroupRoom;
  active: boolean;
  collapsed: boolean;
  hero?: boolean;
  onSelect: () => void;
  buttonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  motionState?: BotMotionState;
}) {
  const showHero = hero && !collapsed;
  const tooltipId = useId();
  const [hover, setHover] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const dismiss = () => setHover(null);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, []);
  useEffect(() => setHover(null), [collapsed]);
  function showHover(button: HTMLButtonElement) {
    if (!collapsed) return;
    const rect = button.getBoundingClientRect();
    setHover({
      left: rect.right + 16,
      top: Math.max(12, Math.min(rect.top, window.innerHeight - 160)),
    });
  }
  return (
    <>
      <button
        {...buttonProps}
        type="button"
        className={`bot-card ${showHero ? 'bot-card--hero' : 'bot-card--compact'} bot-room-card${buttonProps?.className ? ` ${buttonProps.className}` : ''}`}
        aria-label={`${language === 'zh' ? '选择群组' : 'Select Group'} ${room.name}`}
        aria-current={active ? 'true' : undefined}
        aria-describedby={collapsed && hover ? tooltipId : undefined}
        data-bot-primary={showHero || undefined}
        data-companion-reach="row"
        onClick={() => {
          setHover(null);
          onSelect();
        }}
        onMouseEnter={(event) => showHover(event.currentTarget)}
        onMouseLeave={(event) => {
          if (document.activeElement !== event.currentTarget) setHover(null);
        }}
        onFocus={(event) => showHover(event.currentTarget)}
        onBlur={() => setHover(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setHover(null);
          buttonProps?.onKeyDown?.(event);
        }}
      >
        <BotGroupAvatar
          room={room}
          language={language}
          motionState={motionState}
          variant={showHero ? 'hero' : undefined}
        />
        <span className="bot-card-copy" aria-hidden={collapsed}>
          <span className="bot-card-title">
            <span className="bot-card-name">{room.name}</span>
            {showHero && (
              <span className="bot-group-badge">
                {language === 'zh'
                  ? `${room.members.length} 位成员`
                  : `${room.members.length} members`}
              </span>
            )}
          </span>
        </span>
      </button>
      {collapsed && hover && (
        <div id={tooltipId} role="tooltip" className="bot-bio-card" style={hover}>
          <div className="bot-bio-title">
            <strong>{room.name}</strong>
          </div>
          <p>
            {room.members.map((member) => member.display_name || `@${member.handle}`).join(', ')}
          </p>
        </div>
      )}
    </>
  );
}

/** Standalone room list for hosts that do not render the unified sidebar. */
export function BotGroupSection({
  language,
  controller: c,
  collapsed,
  search,
  onSelectGroup,
}: {
  language: BotLanguage;
  controller: BotGroupsController;
  cards?: readonly BotCardView[];
  collapsed: boolean;
  onExpand?: () => void;
  search: string;
  scope?: BotScope;
  onSelectGroup?: (id: string) => void;
}) {
  const query = collapsed ? '' : search.trim().toLocaleLowerCase();
  const rooms = c.groups.filter(
    (room) =>
      !query ||
      `${room.name}\n${room.members.map((member) => `${member.display_name ?? ''} @${member.handle ?? ''}`).join('\n')}`
        .toLocaleLowerCase()
        .includes(query)
  );
  if (!rooms.length && !c.error) return null;
  return (
    <div className="bot-groups-section" data-bot-groups-list>
      {!collapsed && c.error && !c.activeGroupId && (
        <p role="alert" className="bot-error">
          {c.error}
        </p>
      )}
      {rooms.map((room) => (
        <BotGroupCard
          key={room.room_id}
          room={room}
          language={language}
          active={room.room_id === c.activeGroupId}
          collapsed={collapsed}
          motionState={
            room.room_id === c.activeGroupId
              ? botGroupMotionState(c.state, c.error, c.sending)
              : 'idle'
          }
          onSelect={() => (onSelectGroup ?? c.selectGroup)(room.room_id)}
        />
      ))}
    </div>
  );
}
