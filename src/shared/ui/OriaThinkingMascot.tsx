import { createContext, useContext, useSyncExternalStore } from 'react';
import { isObjectCompanionId } from '../constants/objectCompanions';
import {
  defaultObjectCompanion,
  getBotAppearance,
  subscribeBotAppearance,
} from '../lib/botAppearance';
import { ObjectCompanion } from './ObjectCompanion';
import './OriaThinkingMascot.css';

export const ActivityProfileContext = createContext<string | null>(null);

interface OriaThinkingMascotProps {
  profile?: string | null;
  state?: 'thinking' | 'tool' | 'writing';
  size?: number;
  className?: string;
  label?: string;
}

const motion = { thinking: 'thinking', tool: 'executing', writing: 'speaking' } as const;

export function OriaThinkingMascot({
  profile,
  state = 'thinking',
  size = 16,
  className,
  label,
}: OriaThinkingMascotProps) {
  const conversationProfile = useContext(ActivityProfileContext);
  const slug = profile === undefined ? conversationProfile : profile;
  const identity = useSyncExternalStore(
    subscribeBotAppearance,
    () => {
      const { persona, photoDataUrl } = getBotAppearance(slug);
      return photoDataUrl ?? persona;
    },
    () => defaultObjectCompanion(slug)
  );
  return (
    <span
      className={className ? `oria-thinking-mascot ${className}` : 'oria-thinking-mascot'}
      style={{ width: size, height: size }}
      data-oria-mascot
      data-oria-mascot-state={state}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      {isObjectCompanionId(identity) ? (
        <ObjectCompanion appearance={identity} state={motion[state]} />
      ) : (
        <img src={identity} alt="" />
      )}
    </span>
  );
}
