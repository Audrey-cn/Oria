import { Users } from 'lucide-react';
import type {
  CompanionTargetSummary,
  CompanionMissionSnapshot,
  CompanionCursorGaze,
} from '../../electron/shared/companion';
import { ObjectCompanion } from '../shared/ui/ObjectCompanion';
import { defaultObjectCompanion } from '../shared/lib/botAppearance';
import { isObjectCompanionId } from '../shared/constants/objectCompanions';

export function CompanionPortrait({
  appearance,
  profile = null,
  state = 'idle',
  interactive = false,
  externalGaze,
  className,
}: {
  appearance?: Pick<CompanionMissionSnapshot['chiefBotAppearance'], 'silhouette' | 'photoDataUrl'>;
  profile?: string | null;
  state?: string;
  interactive?: boolean;
  externalGaze?: CompanionCursorGaze | null;
  className?: string;
}) {
  if (appearance?.photoDataUrl) {
    return (
      <img
        className={className}
        src={appearance.photoDataUrl}
        data-photo="true"
        alt=""
        draggable={false}
      />
    );
  }
  return (
    <span className={className} aria-hidden="true">
      <ObjectCompanion
        appearance={
          isObjectCompanionId(appearance?.silhouette)
            ? appearance.silhouette
            : defaultObjectCompanion(profile)
        }
        state={state}
        interactive={interactive}
        externalGaze={externalGaze}
        animated={interactive || state !== 'idle'}
      />
    </span>
  );
}

export function CompanionGroupStack({
  group,
  targets,
  variant,
  state,
}: {
  group: CompanionTargetSummary;
  targets?: CompanionTargetSummary[];
  variant: 'list' | 'header' | 'orb';
  state: string;
}) {
  const count = Math.min(
    3,
    Math.max(group.memberTargetIds?.length ?? 0, group.memberSilhouettes?.length ?? 0)
  );
  if (!count) {
    return (
      <span
        className={
          variant === 'orb'
            ? 'companion-orb-vector companion-orb-group'
            : 'companion-target-avatar is-group'
        }
        aria-hidden="true"
      >
        <Users size={variant === 'orb' ? 26 : 12} />
      </span>
    );
  }
  return (
    <span
      className={`companion-group-stack companion-group-stack--${variant}`}
      data-count={count}
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, index) => {
        const id = group.memberTargetIds?.[index];
        const member = id ? targets?.find((target) => target.id === id) : undefined;
        return (
          <CompanionPortrait
            key={index}
            className="companion-group-stack-disc"
            appearance={
              member?.appearance ?? { silhouette: group.memberSilhouettes?.[index] ?? '' }
            }
            profile={member?.ref.kind === 'bot' ? member.ref.profileId : null}
            state={state}
          />
        );
      })}
    </span>
  );
}
