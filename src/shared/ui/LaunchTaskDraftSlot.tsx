import { type ComponentType, Suspense, useEffect, useRef, useState } from 'react';
import { useAppStore, type PendingLaunchTask } from '../../stores/useAppStore';
import {
  LAUNCH_TASK_SETUP_PROMPT,
  LAUNCH_TASK_SETUP_ROUTINE_ID,
  LaunchTaskDraftNotice,
  matchesLaunchTaskSetupPreset,
  mergeLaunchTaskDraft,
} from './LaunchTaskDraftNotice';

interface SetupModalProps {
  routineId: null;
  profile: string | null;
  language: 'zh' | 'en';
  defaults: { name: string; prompt: string; schedule: string; deliver: string };
  onClose: () => void;
  onChanged: () => void;
}

export function LaunchTaskDraftSlot({
  active,
  space,
  language,
  draft,
  hasAttachments,
  onChange,
  profile,
  SetupModal,
}: {
  SetupModal: ComponentType<SetupModalProps>;
  active: boolean;
  space: PendingLaunchTask['space'];
  language: string;
  draft: string;
  hasAttachments: boolean;
  onChange: (text: string) => void;
  /** Host profile for created routines (workbench: composerProfile; bots: the bot's profile). */
  profile?: string | null;
}) {
  const pending = useAppStore((state) => state.pendingLaunchTask);
  const [conflict, setConflict] = useState<{ routineId: string; prompt: string } | null>(null);
  const [preset, setPreset] = useState<{ prompt: string; routineId: string } | null>(null);
  const [openSetup, setOpenSetup] = useState(false);
  useEffect(() => {
    setOpenSetup(false);
    setPreset(null);
  }, [profile, space]);
  useEffect(() => {
    if (!active || pending?.space !== space) return;
    const task = useAppStore.getState().consumePendingLaunchTask(space);
    if (!task) return;
    if (draft || hasAttachments) {
      setConflict({ routineId: task.routineId ?? '', prompt: task.prompt });
      setPreset(null);
    } else {
      setConflict(null);
      onChange(task.prompt);
      setPreset(
        task.routineId === LAUNCH_TASK_SETUP_ROUTINE_ID
          ? { prompt: task.prompt, routineId: task.routineId }
          : null
      );
    }
  }, [active, draft, hasAttachments, onChange, pending, space]);
  // The setup action is only offered while the composer still holds the untouched preset.
  const setup =
    preset &&
    matchesLaunchTaskSetupPreset(draft, preset.prompt, preset.routineId) &&
    !hasAttachments
      ? preset
      : null;
  // The create request may resolve after the host has received an edit or switched profile.
  const latest = useRef({ draft, hasAttachments, profile, active, onChange });
  latest.current = { draft, hasAttachments, profile, active, onChange };
  if (!active) return null;
  const zh = language === 'zh';
  return (
    <>
      <LaunchTaskDraftNotice
        language={language}
        draft={draft}
        conflict={conflict}
        onAppend={() => {
          if (conflict) onChange(mergeLaunchTaskDraft(draft, conflict.prompt));
          setConflict(null);
        }}
        onKeep={() => setConflict(null)}
        setupAction={setup ? (zh ? '设置时间和收件人' : 'Set schedule and recipients') : undefined}
        onSetup={setup ? () => setOpenSetup(true) : undefined}
      />
      {openSetup && (
        <Suspense fallback={null}>
          <SetupModal
            routineId={null}
            profile={profile ?? null}
            language={zh ? 'zh' : 'en'}
            defaults={{
              name: zh ? '每日早报' : 'Morning brief',
              prompt: zh ? LAUNCH_TASK_SETUP_PROMPT.zh : LAUNCH_TASK_SETUP_PROMPT.en,
              schedule: '0 9 * * *',
              deliver: 'local',
            }}
            onClose={() => setOpenSetup(false)}
            onChanged={() => {
              const now = latest.current;
              if (
                setup &&
                now.active &&
                now.profile === profile &&
                !now.hasAttachments &&
                now.draft === setup.prompt
              )
                now.onChange('');
              setOpenSetup(false);
              setPreset(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
