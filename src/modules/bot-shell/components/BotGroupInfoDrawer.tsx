import { formatBotUserError } from '../model/botErrorFormatting';
import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, ListChecks, Plus, Users } from 'lucide-react';
import type { BotGroupsController } from '../hooks/useBotGroups';
import type { BotGroupContext, BotGroupRoom } from '../model/groupTypes';
import type { BotCardView, BotLanguage } from '../model/types';
import { groupCandidates } from '../model/groupCandidates';
import type { BotTasksController } from '../hooks/useBotTasks';
import { botActivityCaption, projectBotActivityFeed } from '../model/botActivityFeed';
import {
  GROUP_GOAL_CHANGE_EVENT,
  readGroupGoal,
  saveGroupGoal,
  type GroupGoalRecord,
} from '../model/groupGoalState';
import { groupStrings } from '../model/groupStrings';
import { groupGoalStageLiveTask } from '../model/groupGoalTasks';
import { companionEndpointKey } from '../hooks/useCompanionScreen';
import {
  BOT_COMPANION_CHANGED_EVENT,
  DEFAULT_COMPANION_CHANGED_EVENT,
  DEFAULT_CONFIG,
  companionScreenOptions,
  getCachedCompanionConfig,
  invalidateCompanionConfigCache,
  readCompanionConfig,
  resolveEffectiveCompanionConfig,
} from '../hooks/useBotEnvironment';
import { BotOrb } from './BotOrb';
import { BotArtifactCards, collectBotArtifacts } from './BotArtifactCards';
import { BotGroupTaskBoard } from './BotGroupTaskBoard';
import { BotEnvironmentCardView, useBotComputer } from './BotEnvironmentCard';
import { BotDrawerDisclosure } from './BotDrawerDisclosure';
import { BotGlassModal } from './BotGlassModal';
import { CompactActivityRow } from './BotRecentActivitySection';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import './bot-environment-card.css';
import './bot-recent-activity.css';
import '../../../shared/ui/form-controls.css';

type GroupDrawerTab = 'tasks' | 'settings';
type GroupTasks = BotTasksController['tasks'];

export interface BotGroupInfoDrawerProps {
  language: BotLanguage;
  controller: Omit<BotGroupsController, 'updateGroupMembers'> &
    Partial<Pick<BotGroupsController, 'updateGroupMembers'>>;
  cards?: readonly BotCardView[];
  hidden?: boolean;
  tab?: GroupDrawerTab;
  onTabChange?: (tab: GroupDrawerTab) => void;
  tasksController?: BotTasksController;
  groupTasks?: GroupTasks;
  onClose: () => void;
}

type MemberUpdate = Parameters<BotGroupsController['updateGroupMembers']>[1];
const normalizeMember = (value: string | null | undefined) =>
  (value ?? 'default').trim().toLocaleLowerCase();

function defaultContext(room: BotGroupRoom, source?: BotGroupContext | null): BotGroupContext {
  const routing = source?.routing === 'lead' ? 'lead' : 'everyone';
  const validLead = room.members.some((member) => member.member_id === source?.lead_member_id);
  return {
    purpose: source?.purpose ?? '',
    notes: source?.notes ?? '',
    routing,
    lead_member_id:
      routing === 'lead'
        ? validLead
          ? source!.lead_member_id
          : room.members.find((member) => !!member.member_id)?.member_id || ''
        : '',
  };
}
const sameContext = (a: BotGroupContext, b: BotGroupContext) =>
  a.purpose === b.purpose &&
  a.notes === b.notes &&
  a.routing === b.routing &&
  a.lead_member_id === b.lead_member_id;

export function BotGroupInfoDrawer(props: BotGroupInfoDrawerProps) {
  const room = props.controller.activeGroup;
  return room ? <GroupInfoFields key={room.room_id} {...props} room={room} /> : null;
}

type GroupEnvironment = {
  key: string;
  profile: string | null;
  label: string;
  profiles: string[];
};

function GroupComputer({
  environment,
  language,
  hidden,
  botRunning,
}: {
  environment: GroupEnvironment;
  language: BotLanguage;
  hidden: boolean;
  botRunning: boolean;
}) {
  const computer = useBotComputer(
    { profile: environment.profile, botName: environment.label, language, botRunning },
    !hidden || botRunning
  );
  return hidden ? null : (
    <CardErrorBoundary language={language}>
      <BotEnvironmentCardView computer={computer} language={language} />
    </CardErrorBoundary>
  );
}

type CompanionConfigSnapshot = typeof DEFAULT_CONFIG;

function buildGroupEnvironments(
  memberProfiles: Array<string | null>,
  defaultConfig: CompanionConfigSnapshot | undefined,
  memberConfigs: Array<CompanionConfigSnapshot | undefined>
): GroupEnvironment[] {
  const environments = new Map<string, GroupEnvironment>();
  memberConfigs.forEach((ownConfig, index) => {
    const profile = memberProfiles[index];
    const resolvedOwn = ownConfig ?? (profile === null ? defaultConfig : undefined);
    if (!resolvedOwn) return;
    const { config } = resolveEffectiveCompanionConfig(
      profile,
      resolvedOwn,
      defaultConfig ?? DEFAULT_CONFIG
    );
    if (!config.sshHost) return;
    const options = companionScreenOptions(config);
    const key = companionEndpointKey({ ...options, host: options.host.toLowerCase() });
    const memberProfile = normalizeMember(profile);
    const existing = environments.get(key);
    if (existing) {
      existing.profiles.push(memberProfile);
      return;
    }
    environments.set(key, {
      key,
      profile,
      label: config.deviceAlias || config.sshHost,
      profiles: [memberProfile],
    });
  });
  return [...environments.values()];
}

function readInitialGroupEnvironments(profiles: Array<string | null>): GroupEnvironment[] {
  const defaultConfig = getCachedCompanionConfig(null);
  const memberConfigs = profiles.map((profile) =>
    profile === null ? defaultConfig : getCachedCompanionConfig(profile)
  );
  return buildGroupEnvironments(profiles, defaultConfig, memberConfigs);
}

function GroupEnvironments({
  room,
  language,
  hidden,
  activeProfiles,
}: {
  room: BotGroupRoom;
  language: BotLanguage;
  hidden: boolean;
  activeProfiles: string[];
}) {
  const zh = language === 'zh';
  const visible = useContext(BotSurfaceVisibleContext);
  const profiles = useMemo(
    () => [
      ...new Set(
        room.members.map((member) =>
          normalizeMember(member.profile) === 'default' ? null : (member.profile ?? null)
        )
      ),
    ],
    [room.members]
  );
  const profileKey = JSON.stringify(profiles);
  const api = window.electronAPI?.oriaCoreRuntime;
  const [snapshot, setSnapshot] = useState(() => ({
    api,
    key: profileKey,
    environments: readInitialGroupEnvironments(profiles),
  }));
  const [selection, setSelection] = useState<Pick<GroupEnvironment, 'key' | 'profile'>>();
  const switcherId = useId();
  useEffect(() => {
    if (!api?.getWorkspaceConfig) return;
    let generation = 0;
    const memberProfiles: Array<string | null> = JSON.parse(profileKey);
    async function refresh() {
      const request = ++generation;
      const shared = readCompanionConfig(api, null);
      const [defaultConfig, memberConfigs] = await Promise.all([
        shared,
        Promise.all(
          memberProfiles.map((profile) =>
            profile === null ? shared : readCompanionConfig(api, profile)
          )
        ),
      ]);
      if (request !== generation) return;
      const next = buildGroupEnvironments(
        memberProfiles,
        defaultConfig ?? getCachedCompanionConfig(null),
        memberConfigs.map(
          (config, index) => config ?? getCachedCompanionConfig(memberProfiles[index])
        )
      );
      setSnapshot({ api, key: profileKey, environments: next });
    }
    const onDefaultChanged = () => {
      invalidateCompanionConfigCache(null);
      void refresh();
    };
    const onBotChanged = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (memberProfiles.includes(detail)) {
        invalidateCompanionConfigCache(detail);
        void refresh();
      }
    };
    void refresh();
    const offProfiles = api?.onProfilesChanged?.(() => void refresh());
    window.addEventListener(DEFAULT_COMPANION_CHANGED_EVENT, onDefaultChanged);
    window.addEventListener(BOT_COMPANION_CHANGED_EVENT, onBotChanged);
    return () => {
      generation++;
      offProfiles?.();
      window.removeEventListener(DEFAULT_COMPANION_CHANGED_EVENT, onDefaultChanged);
      window.removeEventListener(BOT_COMPANION_CHANGED_EVENT, onBotChanged);
    };
  }, [api, profileKey, visible]);

  const environments =
    snapshot.api === api && snapshot.key === profileKey
      ? snapshot.environments
      : readInitialGroupEnvironments(profiles);
  if (!environments.length) return null;
  const running = (environment: GroupEnvironment) =>
    environment.profiles.some((profile) => activeProfiles.includes(profile));
  const selected =
    environments.find((environment) => environment.key === selection?.key) ??
    environments.find((environment) => environment.profile === selection?.profile) ??
    environments.find(running) ??
    environments[0];
  const selectedIndex = environments.indexOf(selected);
  const title = zh ? '运行环境' : 'Environments';
  const computer = (
    <GroupComputer
      key={selected.profile}
      environment={selected}
      language={language}
      hidden={hidden}
      botRunning={running(selected)}
    />
  );
  return (
    <section className="bot-info-section" aria-label={title} data-bot-environment-section>
      {environments.length === 1 ? (
        computer
      ) : (
        <>
          <div
            role="tablist"
            aria-label={zh ? '切换群组设备' : 'Switch group device'}
            className="bot-env-group-switcher"
            onKeyDown={(event) => {
              let nextIndex: number;
              switch (event.key) {
                case 'ArrowLeft':
                  nextIndex = (selectedIndex - 1 + environments.length) % environments.length;
                  break;
                case 'ArrowRight':
                  nextIndex = (selectedIndex + 1) % environments.length;
                  break;
                case 'Home':
                  nextIndex = 0;
                  break;
                case 'End':
                  nextIndex = environments.length - 1;
                  break;
                default:
                  return;
              }
              event.preventDefault();
              setSelection(environments[nextIndex]);
              const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
              tabs[nextIndex]?.focus();
            }}
          >
            {environments.map((environment, index) => (
              <button
                key={environment.key}
                type="button"
                role="tab"
                id={`${switcherId}-${index}`}
                aria-controls={`${switcherId}-panel`}
                aria-selected={environment === selected}
                tabIndex={environment === selected ? 0 : -1}
                data-running={running(environment)}
                title={environment.label}
                onClick={() => setSelection(environment)}
              >
                <span>{environment.label}</span>
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`${switcherId}-panel`}
            aria-labelledby={`${switcherId}-${selectedIndex}`}
          >
            {computer}
          </div>
        </>
      )}
    </section>
  );
}

function GroupGoal({
  language,
  controller: c,
  room,
  readOnly,
}: {
  language: BotLanguage;
  controller: BotGroupInfoDrawerProps['controller'];
  room: BotGroupRoom;
  readOnly: boolean;
}) {
  const t = groupStrings(language);
  const zh = language === 'zh';
  const actions = c.goalController;
  const goal = actions?.goal;
  const [edit, setEdit] = useState<{ base: GroupGoalRecord | null; title: string } | null>(null);
  const [error, setError] = useState('');
  if (!actions) return null;

  function save(event: FormEvent) {
    event.preventDefault();
    const title = edit?.title.trim();
    if (!actions || !edit || !title || readOnly) return;
    try {
      const latest = readGroupGoal(room.room_id);
      if (latest?.goalId !== edit.base?.goalId || latest?.title !== edit.base?.title) {
        setError(
          zh
            ? '群目标已更新，请重新打开编辑。'
            : 'The group goal changed. Reopen the editor to try again.'
        );
        return;
      }
      if (latest) {
        // Keep the goal identity and latest stage progress when updating the title.
        const result = saveGroupGoal({ ...latest, title, updatedAt: Date.now() }, latest);
        if (result.status !== 'saved') {
          setError(t.saveFailed);
          return;
        }
        window.dispatchEvent(new CustomEvent(GROUP_GOAL_CHANGE_EVENT));
      } else {
        actions.createGoal({ title });
      }
      setError('');
      setEdit(null);
    } catch (cause) {
      setError(formatBotUserError(cause, language) || t.saveFailed);
    }
  }

  return (
    <section className="bot-info-section" aria-label={t.groupGoal}>
      <div className="bot-info-card bot-group-form">
        <h3 className="bot-info-section-title">{t.groupGoal}</h3>
        {edit ? (
          <form className="bot-group-form" onSubmit={save}>
            <input
              autoFocus
              aria-label={t.groupGoal}
              value={edit.title}
              onChange={(event) => setEdit({ ...edit, title: event.target.value })}
            />
            <div className="bot-group-form-actions">
              <button
                type="submit"
                className="bot-group-button"
                disabled={readOnly || !edit.title.trim()}
              >
                {t.save}
              </button>
              <button
                type="button"
                className="bot-group-button"
                onClick={() => {
                  setError('');
                  setEdit(null);
                }}
              >
                {t.cancel}
              </button>
            </div>
            {error && (
              <p className="bot-error" role="alert">
                {error}
              </p>
            )}
          </form>
        ) : (
          <button
            type="button"
            className="bot-env-link"
            style={{
              justifySelf: 'start',
              maxWidth: '100%',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={goal?.title}
            aria-label={goal ? (zh ? '编辑群目标' : 'Edit group goal') : undefined}
            disabled={readOnly}
            onClick={() => setEdit({ base: goal ?? null, title: goal?.title ?? '' })}
          >
            {goal?.title || (zh ? '点击设定群目标' : 'Set group goal')}
          </button>
        )}
      </div>
    </section>
  );
}

function GroupActivity({
  language,
  controller: c,
  room,
  tasksController,
  groupTasks = [],
  hidden,
}: Pick<
  BotGroupInfoDrawerProps,
  'language' | 'controller' | 'tasksController' | 'groupTasks' | 'hidden'
> & {
  room: BotGroupRoom;
}) {
  const zh = language === 'zh';
  const t = groupStrings(language);
  const previewCount = 3;
  const [expanded, setExpanded] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const goal = c.goalController?.goal;
  const firstOpen = goal?.stages.find((stage) => stage.status !== 'done');
  const stageTask =
    goal?.roomId === room.room_id && goal.status !== 'completed' && firstOpen
      ? groupGoalStageLiveTask(goal, firstOpen.id, groupTasks)
      : undefined;
  const attentionId =
    stageTask?.status === 'paused' || stageTask?.status === 'awaiting_approval'
      ? stageTask.id
      : null;
  useEffect(() => {
    if (attentionId && !hidden) setBoardOpen(true);
  }, [attentionId, hidden]);
  const listId = useId();
  const boardId = useId();
  const historyPending = c.historyStatus ? c.historyStatus === 'loading' : c.loading;
  const readOnly =
    c.creating || (c.loading && c.state?.room.room_id !== room.room_id) || historyPending;
  const members = new Map(
    room.members.flatMap((member) =>
      member.member_id ? [[member.member_id, member] as const] : []
    )
  );
  const roomEvents = c.events.filter((event) => event.room_id === room.room_id);
  const artifactGroups = new Map<string, { sessionId?: string; paths: Set<string> }>();
  for (const event of roomEvents) {
    if (event.kind === 'message.user' || event.payload.is_error) continue;
    const member = members.get(
      typeof event.payload.member_id === 'string' ? event.payload.member_id : event.actor.id
    );
    const sessionId =
      typeof event.payload.session_id === 'string'
        ? event.payload.session_id
        : typeof member?.session_id === 'string'
          ? member.session_id
          : undefined;
    const workspace =
      typeof event.payload.cwd === 'string'
        ? event.payload.cwd
        : typeof member?.cwd === 'string'
          ? member.cwd
          : undefined;
    const key = sessionId ?? '';
    const group = artifactGroups.get(key) ?? { sessionId, paths: new Set<string>() };
    for (const path of collectBotArtifacts(
      typeof event.payload.text === 'string' ? event.payload.text : '',
      event.payload,
      workspace
    ))
      group.paths.add(path);
    if (group.paths.size) artifactGroups.set(key, group);
  }
  for (const task of groupTasks) {
    if (!task.delivery?.artifacts.length) continue;
    const key = task.sessionId ?? '';
    const group = artifactGroups.get(key) ?? {
      sessionId: task.sessionId ?? undefined,
      paths: new Set<string>(),
    };
    for (const path of task.delivery.artifacts) group.paths.add(path);
    artifactGroups.set(key, group);
  }

  const taskActivity = projectBotActivityFeed(
    {
      selectedBot: {
        id: room.room_id,
        sessionId: room.room_id,
        kind: 'group',
        profile: null,
        displayName: room.name,
        subtitle: '',
        updatedAt: null,
        running: false,
        linkedSessionCount: 0,
        linkedRoutineCount: 0,
      },
      info: { loading: false, errors: {}, routines: null, memory: null, memories: null },
    },
    groupTasks
  ).map((item) => ({
    id: item.id,
    time: item.timestamp ?? 0,
    status: item.status,
    caption: botActivityCaption(item, language),
    title: item.title,
    detail: item.detail,
  }));
  const recent = roomEvents
    .filter((event) => event.kind === 'message.member' || event.kind === 'room.assignment')
    .map((event) => {
      const member = members.get(event.actor.id);
      const time = event.created_at < 1e12 ? event.created_at * 1000 : event.created_at;
      return {
        id: event.event_id,
        time,
        status: event.payload.is_error ? 'failed' : 'completed',
        caption: event.kind === 'room.assignment' ? (zh ? '任务分配' : 'Assignment') : '',
        title: member?.display_name || member?.handle || room.name,
        detail: typeof event.payload.text === 'string' ? event.payload.text.trim() : undefined,
      };
    })
    .concat(taskActivity)
    .sort((a, b) => b.time - a.time);
  const activityTitle = zh ? '近期活动' : 'Recent activity';
  const outputsTitle = zh ? '输出内容' : 'Outputs';
  return (
    <>
      <GroupEnvironments
        language={language}
        room={room}
        hidden={!!hidden}
        activeProfiles={(c.state?.driver_status?.member_activity ?? [])
          .filter((activity) => ['running', 'stopping'].includes(activity.status))
          .flatMap((activity) => {
            const member = room.members.find((item) => item.member_id === activity.member_id);
            return member ? [normalizeMember(member.profile)] : [];
          })}
      />
      <GroupGoal controller={c} language={language} room={room} readOnly={readOnly} />
      <section
        className="bot-info-section bot-recent-activity"
        aria-label={activityTitle}
        aria-busy={(!recent.length && (historyPending || tasksController?.loading)) || undefined}
        data-bot-recent-activity
      >
        <h3 className="bot-info-section-title">{activityTitle}</h3>
        {recent.length ? (
          <ul id={listId} className="bot-recent-list">
            {(expanded ? recent : recent.slice(0, previewCount)).map((item) => {
              const date = new Date(item.time);
              const at = item.time && Number.isFinite(date.getTime()) ? date.toISOString() : null;
              return (
                <CompactActivityRow
                  key={item.id}
                  title={item.title}
                  caption={item.caption}
                  time={at}
                  status={item.status}
                  language={language}
                >
                  {item.detail && item.detail !== item.title && (
                    <p className="bot-recent-detail">{item.detail}</p>
                  )}
                </CompactActivityRow>
              );
            })}
          </ul>
        ) : historyPending || tasksController?.loading || c.historyStatus === 'error' ? null : (
          <p className="bot-info-detail">{zh ? '暂无近期活动' : 'No recent activity'}</p>
        )}
        {recent.length > previewCount && (
          <BotDrawerDisclosure
            expanded={expanded}
            controls={listId}
            moreLabel={zh ? '显示更多' : 'Show more'}
            language={language}
            onToggle={() => setExpanded(!expanded)}
          />
        )}
      </section>
      {artifactGroups.size > 0 && (
        <section
          className="bot-info-section bot-outputs"
          aria-label={outputsTitle}
          data-bot-outputs-section
        >
          <h3 className="bot-info-section-title">{outputsTitle}</h3>
          {[...artifactGroups.entries()].map(([key, group]) => (
            <CardErrorBoundary language={language} key={key}>
              <BotArtifactCards
                paths={[...group.paths]}
                sessionId={group.sessionId}
                language={language}
              />
            </CardErrorBoundary>
          ))}
        </section>
      )}
      {c.goalController && (
        <details
          className="bot-info-collapsible"
          open={boardOpen}
          onToggle={(event) => setBoardOpen(event.currentTarget.open)}
        >
          <summary className="bot-disclosure-summary" aria-controls={boardId}>
            <ListChecks size={14} aria-hidden="true" />
            <span>{t.taskBoard}</span>
          </summary>
          <div className="bot-info-collapsible-content" id={boardId}>
            {boardOpen && (
              <BotGroupTaskBoard
                language={language}
                roomName={room.name}
                members={room.members.map(
                  (member) => member.display_name || member.handle || member.profile || ''
                )}
                goalController={c.goalController}
                tasksController={tasksController}
                taskMembers={room.members}
                onSendPrompt={c.sendMessage}
                busy={c.busy || c.sending || c.state?.driver_status?.working}
                readOnly={readOnly}
              />
            )}
          </div>
        </details>
      )}
    </>
  );
}

function GroupInfoFields({
  language,
  controller: c,
  cards = [],
  hidden = false,
  tab,
  onTabChange,
  tasksController,
  groupTasks,
  onClose,
  room,
}: BotGroupInfoDrawerProps & { room: BotGroupRoom }) {
  const t = groupStrings(language);
  const zh = language === 'zh';
  const [localTab, setLocalTab] = useState<GroupDrawerTab>('settings');
  const activeTab = tab ?? localTab;
  const selectTab = onTabChange ?? setLocalTab;
  const activityLabel = zh ? '动态' : 'Activity';
  const settingsLabel = zh ? '群组设置' : 'Group settings';
  const panelLabel = activeTab === 'tasks' ? activityLabel : settingsLabel;
  const [name, setName] = useState(room.name);
  const [context, setContext] = useState(() => defaultContext(room, c.state?.context));
  const nameDirty = useRef(false);
  const contextDirty = useRef(false);
  const nameRef = useRef(name);
  const contextRef = useRef(context);
  nameRef.current = name;
  contextRef.current = context;
  const alive = useRef(true);
  const actionInFlight = useRef(false);
  const [saving, setSaving] = useState<'name' | 'context' | 'disband' | 'members' | null>(null);
  const [saved, setSaved] = useState<'name' | 'context' | null>(null);
  const [error, setError] = useState('');
  const [confirmDisband, setConfirmDisband] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState('');
  const [membersModalOpen, setMembersModalOpen] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const fieldId = useId();
  const busy = c.busy || saving !== null;
  const contextReady = c.state?.room.room_id === room.room_id;
  const backing = useMemo(() => defaultContext(room, c.state?.context), [room, c.state?.context]);
  const updateGroupMembers = c.updateGroupMembers;
  const memberBusy = busy || !contextReady;
  const availableMembers = useMemo(
    () =>
      groupCandidates(cards).filter(
        (candidate) =>
          !room.members.some(
            (member) =>
              (!!member.member_id && member.member_id === candidate.member_id) ||
              normalizeMember(member.profile) === normalizeMember(candidate.profile)
          )
      ),
    [cards, room.members]
  );
  const selectedMember = availableMembers.find((member) => member.profile === selectedProfile);
  const validMembers = room.members.filter((member) => !!member.member_id);
  const leadId = validMembers.some((member) => member.member_id === context.lead_member_id)
    ? context.lead_member_id
    : validMembers[0]?.member_id || '';
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!hidden) drawer.current?.focus();
  }, [hidden]);
  useEffect(() => {
    if (!nameDirty.current) setName(room.name);
    else if (nameRef.current === room.name) nameDirty.current = false;
  }, [room.name]);
  useEffect(() => {
    if (!contextDirty.current) setContext(backing);
    else if (sameContext(contextRef.current, backing)) contextDirty.current = false;
    else {
      // Membership polls may invalidate a dirty lead without invalidating the other drafts.
      const validDraft = defaultContext(room, contextRef.current);
      if (!sameContext(validDraft, contextRef.current)) setContext(validDraft);
    }
  }, [backing, room]);
  function editContext(patch: Partial<BotGroupContext>) {
    contextDirty.current = true;
    setSaved(null);
    setContext((value) => ({ ...value, ...patch }));
  }
  async function save(kind: 'name' | 'context', event?: FormEvent) {
    event?.preventDefault();
    if (
      c.busy ||
      actionInFlight.current ||
      (kind === 'context' && !contextReady) ||
      (kind === 'name' && !name.trim()) ||
      (kind === 'context' && context.routing === 'lead' && !leadId)
    )
      return;
    if (kind === 'name' && name.trim() === room.name) {
      nameDirty.current = false;
      return;
    }
    actionInFlight.current = true;
    setSaving(kind);
    setError('');
    setSaved(null);
    const nextName = name.trim();
    const nextContext = { ...context, lead_member_id: context.routing === 'lead' ? leadId : '' };
    try {
      const accepted = await (kind === 'name'
        ? c.renameRoom(nextName)
        : c.updateContext(nextContext));
      if (!alive.current) return;
      if (accepted) {
        if (kind === 'name' && nameRef.current.trim() === nextName) {
          setName(nextName);
          setSaved(kind);
        } else if (
          kind === 'context' &&
          sameContext(defaultContext(room, contextRef.current), nextContext)
        )
          setSaved(kind);
      } else setError(t.saveFailed);
    } catch (cause) {
      if (alive.current) setError(formatBotUserError(cause, language) || t.saveFailed);
    } finally {
      actionInFlight.current = false;
      if (alive.current) setSaving(null);
    }
  }
  async function disband() {
    if (!confirmDisband || c.busy || actionInFlight.current) return;
    actionInFlight.current = true;
    setSaving('disband');
    setError('');
    try {
      const accepted = await c.disbandRoom();
      if (alive.current && !accepted) setError(t.disbandFailed);
    } catch (cause) {
      if (alive.current) setError(formatBotUserError(cause, language) || t.disbandFailed);
    } finally {
      actionInFlight.current = false;
      if (alive.current) setSaving(null);
    }
  }
  async function updateMembers(input: MemberUpdate) {
    if (!updateGroupMembers || memberBusy || actionInFlight.current) return;
    actionInFlight.current = true;
    setSaving('members');
    setError('');
    setSaved(null);
    try {
      const accepted = await updateGroupMembers(room.room_id, input);
      if (!alive.current) return;
      if (!accepted) {
        setError(t.membersFailed);
        return;
      }
      if (input.add_members?.length) setSelectedProfile('');
      if (input.remove_members?.length) {
        const remaining = room.members.filter(
          (member) =>
            !input.remove_members!.some(
              (profile) => normalizeMember(profile) === normalizeMember(member.profile)
            )
        );
        setContext((draft) => defaultContext({ ...room, members: remaining }, draft));
      }
    } catch {
      if (alive.current) setError(t.membersFailed);
    } finally {
      actionInFlight.current = false;
      if (alive.current) setSaving(null);
    }
  }
  return (
    <aside
      ref={drawer}
      tabIndex={-1}
      aria-label={panelLabel}
      className="bot-drawer bot-group-drawer"
      hidden={hidden}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          event.currentTarget.contains(event.target as Node) &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="bot-drawer-heading bot-info-heading">
        <div
          role="tablist"
          aria-label={zh ? '群组面板' : 'Group panel'}
          className="bot-drawer-tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tasks'}
            aria-controls={`${fieldId}-tasks`}
            onClick={() => selectTab('tasks')}
          >
            {activityLabel}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'settings'}
            aria-controls={`${fieldId}-settings`}
            onClick={() => selectTab('settings')}
          >
            {zh ? '设置' : 'Settings'}
          </button>
        </div>
      </div>
      <div
        id={`${fieldId}-tasks`}
        role="region"
        tabIndex={0}
        aria-label={activityLabel}
        hidden={activeTab !== 'tasks'}
        className="bot-info-content bot-drawer-scroll"
      >
        {activeTab === 'tasks' && (
          <GroupActivity
            language={language}
            controller={c}
            room={room}
            hidden={hidden}
            tasksController={tasksController}
            groupTasks={groupTasks}
          />
        )}
      </div>
      <div
        id={`${fieldId}-settings`}
        role="region"
        tabIndex={0}
        aria-label={settingsLabel}
        hidden={activeTab !== 'settings'}
        className="bot-info-content bot-drawer-scroll"
      >
        <form
          className="bot-group-settings-section bot-group-form"
          onSubmit={(event) => {
            void save('name', event);
          }}
        >
          <div className="bot-group-label-row">
            <label htmlFor={`${fieldId}-name`}>{t.groupName}</label>
            {(saving === 'name' || saved === 'name') && (
              <span role="status" className="bot-group-status">
                {saving === 'name' ? t.saving : t.saved}
              </span>
            )}
          </div>
          <input
            id={`${fieldId}-name`}
            type="text"
            value={name}
            placeholder={zh ? '输入群聊名称，失焦或回车自动保存' : 'Enter group name…'}
            onChange={(event) => {
              nameDirty.current = true;
              setSaved(null);
              setName(event.target.value);
            }}
            onBlur={() => {
              if (nameDirty.current && name.trim() && name.trim() !== room.name) {
                void save('name');
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void save('name');
              }
            }}
          />
        </form>
        <form
          className="bot-group-settings-section bot-group-form"
          aria-busy={!contextReady}
          onSubmit={(event) => {
            void save('context', event);
          }}
        >
          {!contextReady && (
            <p role="status" className="bot-group-status">
              {t.loadingContext}
            </p>
          )}
          <label htmlFor={`${fieldId}-routing`}>{t.routing}</label>
          <select
            id={`${fieldId}-routing`}
            disabled={!contextReady}
            value={context.routing}
            onChange={(event) => {
              const routing = event.target.value === 'lead' ? 'lead' : 'everyone';
              editContext({ routing, lead_member_id: routing === 'lead' ? leadId : '' });
            }}
          >
            <option value="lead">{t.leadRouting}</option>
            <option value="everyone">{t.everyoneRouting}</option>
          </select>
          {context.routing === 'lead' && (
            <>
              <label htmlFor={`${fieldId}-lead`}>{t.leadMember}</label>
              <select
                id={`${fieldId}-lead`}
                value={leadId}
                onChange={(event) => editContext({ lead_member_id: event.target.value })}
                disabled={!contextReady || !validMembers.length}
              >
                {validMembers.map((member) => (
                  <option value={member.member_id!} key={member.member_id}>
                    {member.display_name || member.handle || member.member_id}
                    {member.handle ? ` · @${String(member.handle).replace(/^@/, '')}` : ''}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor={`${fieldId}-purpose`}>{t.purpose}</label>
          <textarea
            id={`${fieldId}-purpose`}
            disabled={!contextReady}
            rows={4}
            placeholder={
              zh
                ? '描述这个群聊的协作目标、分工规则或背景信息…'
                : 'Describe this group’s goal, roles, or shared context…'
            }
            value={context.purpose}
            onChange={(event) => editContext({ purpose: event.target.value })}
          />
          <div className="bot-group-form-actions">
            <button
              type="submit"
              aria-label={t.saveContext}
              disabled={!contextReady || busy || (context.routing === 'lead' && !leadId)}
              className="bot-group-button"
            >
              {saving === 'context' ? t.saving : t.save}
            </button>
            {saved === 'context' && (
              <span role="status" className="bot-group-status">
                {t.saved}
              </span>
            )}
          </div>
        </form>
        <section
          className="bot-group-settings-section"
          aria-label={updateGroupMembers ? t.memberManagement : t.members}
        >
          <span className="bot-group-field-label">
            {updateGroupMembers ? t.memberManagement : t.members}
          </span>
          <button
            type="button"
            className="bot-group-members-trigger"
            onClick={() => setMembersModalOpen(true)}
          >
            <span className="bot-group-members-trigger-left">
              <Users size={14} aria-hidden="true" />
              <span>{zh ? `${room.members.length} 位成员` : `${room.members.length} members`}</span>
            </span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </section>
        {membersModalOpen && (
          <BotGlassModal
            onClose={() => {
              setMembersModalOpen(false);
              setAddingMember(false);
            }}
            title={updateGroupMembers ? t.memberManagement : t.members}
            busy={saving === 'members'}
          >
            <div className="bot-group-members-modal" aria-busy={saving === 'members'}>
              <div className="bot-group-members-modal-bar">
                <span className="bot-group-status">
                  {zh ? `共 ${room.members.length} 位成员` : `${room.members.length} members`}
                </span>
                {updateGroupMembers && (
                  <button
                    type="button"
                    className="bot-group-button bot-group-add-toggle"
                    disabled={memberBusy || !availableMembers.length}
                    onClick={() => setAddingMember((value) => !value)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>{t.addMember}</span>
                  </button>
                )}
              </div>
              {updateGroupMembers && addingMember && (
                <div className="bot-group-add-member-inline">
                  <select
                    id={`${fieldId}-add-member`}
                    aria-label={t.addMember}
                    value={selectedMember?.profile ?? ''}
                    disabled={memberBusy || !availableMembers.length}
                    onChange={(event) => setSelectedProfile(event.target.value)}
                  >
                    <option value="">{t.addMember}</option>
                    {availableMembers.map((member) => (
                      <option key={member.member_id || member.profile} value={member.profile}>
                        {member.display_name || member.handle || member.profile}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="bot-group-button bot-group-button--primary"
                    disabled={memberBusy || !selectedMember}
                    onClick={() => {
                      if (selectedMember) {
                        void updateMembers({ add_members: [selectedMember.profile] });
                        setAddingMember(false);
                      }
                    }}
                  >
                    {zh ? '添加' : 'Add'}
                  </button>
                </div>
              )}
              {updateGroupMembers && (!availableMembers.length || saving === 'members') && (
                <p role="status" className="bot-group-status">
                  {saving === 'members' ? t.membersUpdating : t.noAvailableMembers}
                </p>
              )}
              <ul className="bot-group-roster">
                {room.members.map((member, index) => (
                  <li key={member.member_id || `${member.profile}:${index}`}>
                    <span aria-hidden="true">
                      <BotOrb
                        slug={
                          !member.profile || member.profile === 'default' ? null : member.profile
                        }
                        size="mini"
                        language={language}
                      />
                    </span>
                    <span className="bot-group-roster-copy">
                      <span>{member.display_name || member.handle || member.member_id}</span>
                      {member.handle && (
                        <span className="bot-group-handle">
                          @{String(member.handle).replace(/^@/, '')}
                        </span>
                      )}
                    </span>
                    {backing.routing === 'lead' && backing.lead_member_id === member.member_id && (
                      <span className="bot-group-lead-badge">{t.lead}</span>
                    )}
                    {updateGroupMembers && (
                      <span className="bot-group-member-controls">
                        {backing.routing === 'lead' &&
                          backing.lead_member_id !== member.member_id && (
                            <button
                              type="button"
                              className="bot-group-button bot-group-member-action"
                              aria-label={`${t.setAsLead}: ${member.display_name || member.handle || member.member_id}`}
                              disabled={memberBusy || !member.member_id}
                              onClick={() => {
                                void updateMembers({ lead: member.member_id });
                              }}
                            >
                              {t.setAsLead}
                            </button>
                          )}
                        <button
                          type="button"
                          className="bot-group-button bot-group-member-action"
                          aria-label={`${t.removeMember}: ${member.display_name || member.handle || member.member_id}`}
                          disabled={memberBusy || room.members.length <= 1 || !member.profile}
                          onClick={() => {
                            if (room.members.length > 1 && member.profile)
                              void updateMembers({ remove_members: [member.profile] });
                          }}
                        >
                          {t.removeMember}
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {error && (
                <p role="alert" className="bot-error">
                  {error}
                </p>
              )}
            </div>
          </BotGlassModal>
        )}
        {error && (
          <p role="alert" className="bot-error">
            {error}
          </p>
        )}
        <div className="bot-group-disband">
          {confirmDisband ? (
            <>
              <p>{t.disbandQuestion}</p>
              <div className="bot-group-form-actions">
                <button
                  type="button"
                  className="bot-group-button bot-group-button--danger"
                  disabled={busy}
                  onClick={() => {
                    void disband();
                  }}
                >
                  {saving === 'disband' ? t.actionInProgress : t.confirmDisband}
                </button>
                <button
                  type="button"
                  className="bot-group-button"
                  disabled={busy}
                  onClick={() => setConfirmDisband(false)}
                >
                  {t.cancel}
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="bot-group-button bot-group-button--danger"
              disabled={busy}
              onClick={() => setConfirmDisband(true)}
            >
              {t.disband}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
