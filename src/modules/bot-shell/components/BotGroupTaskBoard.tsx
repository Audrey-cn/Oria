import { BotTaskOutcomeBadges } from './BotTaskDeliveryCard';
import { formatBotUserError } from '../model/botErrorFormatting';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Circle, Plus, X } from 'lucide-react';
import { BotTaskApprovalCard } from './BotTaskApprovalCard';
import type { GroupGoalActions } from '../model/groupGoalState';
import { groupStagnationText, groupStrings } from '../model/groupStrings';
import type { BotLanguage } from '../model/types';
import type { BotTasksController } from '../hooks/useBotTasks';
import type { BotGroupMember } from '../model/groupTypes';
import {
  acceptGroupGoalTaskDelivery,
  buildGroupGoalStageTaskInput,
  collectGroupGoalDelivery,
  groupGoalPausedStageTask,
  groupGoalStageLiveTask,
  groupGoalStageSnapshots,
  resumeGroupGoalStageTask,
} from '../model/groupGoalTasks';

export interface BotGroupTaskBoardProps {
  language: BotLanguage;
  roomName: string;
  members: string[];
  goalController?: Pick<
    GroupGoalActions,
    | 'goal'
    | 'conflict'
    | 'createGoal'
    | 'addStage'
    | 'setCriteria'
    | 'cycleStageStatus'
    | 'removeStage'
    | 'clearGoal'
    | 'buildGoalGrillPrompt'
    | 'buildStrategyPivotPrompt'
    | 'dismissStagnation'
  > &
    Partial<Pick<GroupGoalActions, 'setStageStatus'>>;
  tasksController?: BotTasksController;
  taskMembers?: readonly BotGroupMember[];
  onSendPrompt?: (text: string) => void | Promise<unknown>;
  busy?: boolean;
  readOnly?: boolean;
}

export function BotGroupTaskBoard({
  language,
  roomName,
  members,
  goalController: c,
  tasksController,
  taskMembers = [],
  onSendPrompt,
  busy = false,
  readOnly = false,
}: BotGroupTaskBoardProps) {
  const t = groupStrings(language);
  const [expanded, setExpanded] = useState(true);
  const [editingGoal, setEditingGoal] = useState(false);
  const [title, setTitle] = useState('');
  const [criteria, setCriteria] = useState('');
  const [editingCriteria, setEditingCriteria] = useState(false);
  const [stageTitle, setStageTitle] = useState('');
  const [stageOwner, setStageOwner] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [deploying, setDeploying] = useState<string[]>([]);
  const [collecting, setCollecting] = useState(false);
  const deployingRef = useRef(new Set<string>());
  const [resuming, setResuming] = useState<string[]>([]);
  const resumingRef = useRef(new Set<string>());
  const sendingRef = useRef(false);
  const alive = useRef(true);
  const goalId = c?.goal?.goalId;
  const currentGoalId = useRef(goalId);
  currentGoalId.current = goalId;
  const currentGoal = useRef(c?.goal);
  currentGoal.current = c?.goal;
  const listId = useId();
  useEffect(() => {
    setEditingCriteria(false);
    setCriteria('');
    setStageTitle('');
    setStageOwner('');
    setError('');
  }, [goalId]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!c?.goal || !c.setStageStatus || !tasksController) return;
    for (const stage of c.goal.stages) {
      const latest = groupGoalStageSnapshots(c.goal, stage.id, tasksController.tasks)[0];
      if (
        stage.status === 'in_progress' &&
        latest &&
        ['failed', 'cancelled'].includes(latest.status)
      )
        c.setStageStatus(stage.id, 'blocked', latest.lastError?.message ?? latest.status);
    }
  }, [c, tasksController]);
  if (!c) return null;
  const goal = c.goal;
  const hosted = !!tasksController && !!c.setStageStatus;
  const roomTasks = goal
    ? (tasksController?.tasks ?? []).filter(
        (task) => task.groupId === goal.roomId && task.metadata?.goalId === goal.goalId
      )
    : [];
  const ownerOptions = taskMembers.length
    ? taskMembers
        .map((member) => ({
          id: member.member_id || member.profile || '',
          label: member.display_name || member.handle || member.profile || member.member_id || '',
        }))
        .filter((member) => member.id)
    : [...new Set(members)].map((name) => ({ id: name, label: name }));
  let teamDelivery: ReturnType<typeof collectGroupGoalDelivery> | undefined;
  let evidenceError = '';
  if (hosted && goal?.status === 'completed') {
    try {
      teamDelivery = collectGroupGoalDelivery(goal, roomTasks);
    } catch (cause) {
      evidenceError = formatBotUserError(cause, language);
    }
  }
  const collected =
    !!teamDelivery &&
    teamDelivery.taskIds.every(
      (id) => roomTasks.find((task) => task.id === id)?.delivery?.acknowledgedAt != null
    );
  const disabled = readOnly;
  const promptDisabled = disabled || busy || sending;
  const parseCriteria = () =>
    criteria
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  const done = goal?.stages.filter((stage) => stage.status === 'done').length ?? 0;
  const stageLabels = {
    pending: t.stagePending,
    in_progress: t.stageInProgress,
    done: t.stageDone,
    blocked: t.stageBlocked,
  };
  function createGoal(event: FormEvent) {
    event.preventDefault();
    if (disabled || !title.trim()) return;
    c!.createGoal({ title: title.trim(), criteria: parseCriteria() });
    setTitle('');
    setCriteria('');
    setEditingGoal(false);
    setExpanded(true);
  }
  function addStage(event: FormEvent) {
    event.preventDefault();
    if (disabled || !stageTitle.trim()) return;
    const owner = ownerOptions.some((member) => member.id === stageOwner) ? stageOwner : '';
    if (owner) c!.addStage(stageTitle.trim(), owner);
    else c!.addStage(stageTitle.trim());
    setStageTitle('');
    setStageOwner('');
  }
  async function resumeStage(task: (typeof roomTasks)[number]) {
    if (!goal || disabled || busy || !tasksController?.resumeTask) return;
    const key = `${goal.roomId}:${goal.goalId}:${goal.stages.find((stage) => stage.id === task.metadata?.stageId)?.id}`;
    if (
      resumingRef.current.has(key) ||
      !goal.stages.some(
        (stage) =>
          stage.id === task.metadata?.stageId && stage.ownerBot === task.metadata?.stageOwner
      ) ||
      groupGoalPausedStageTask(goal, String(task.metadata?.stageId ?? ''), roomTasks)?.id !==
        task.id
    )
      return;
    resumingRef.current.add(key);
    setResuming((previous) => [...previous, key]);
    setError('');
    try {
      // Validated here first: a pending approval, a completed goal or another
      // owner fails closed before the ledger is touched.
      resumeGroupGoalStageTask(goal, task);
      await tasksController.resumeTask(task.id);
    } catch (cause) {
      if (alive.current && currentGoal.current?.goalId === goal.goalId)
        setError(formatBotUserError(cause, language));
    } finally {
      resumingRef.current.delete(key);
      if (alive.current) setResuming((previous) => previous.filter((value) => value !== key));
    }
  }
  async function deployStage(stageId: string) {
    if (!goal || disabled || busy || !tasksController || !c?.setStageStatus) return;
    const key = `${goal.roomId}:${goal.goalId}:${stageId}`;
    // An earlier stage must be accepted first, whether or not a paused task exists.
    if (
      deployingRef.current.has(key) ||
      resumingRef.current.has(key) ||
      groupGoalStageLiveTask(goal, stageId, roomTasks)
    )
      return;
    deployingRef.current.add(key);
    setDeploying((previous) => [...previous, key]);
    setError('');
    const submitted = goal;
    try {
      const input = buildGroupGoalStageTaskInput(goal, stageId, taskMembers, language);
      const task = await tasksController.createTask(input);
      const latest = currentGoal.current;
      if (
        !alive.current ||
        latest?.goalId !== submitted.goalId ||
        latest.roomId !== submitted.roomId
      )
        return;
      if (!task)
        throw new Error(
          language === 'zh' ? '阶段部署失败，请重试。' : 'Stage deployment failed. Try again.'
        );
      const currentStage = latest.stages.find((stage) => stage.id === stageId);
      if (
        currentStage &&
        currentStage.ownerBot === input.metadata?.stageOwner &&
        currentStage.status !== 'done'
      )
        c.setStageStatus(stageId, 'in_progress');
    } catch (cause) {
      if (alive.current && currentGoal.current?.goalId === submitted.goalId)
        setError(formatBotUserError(cause, language));
    } finally {
      deployingRef.current.delete(key);
      if (alive.current) setDeploying((previous) => previous.filter((value) => value !== key));
    }
  }
  function acceptStage(task: (typeof roomTasks)[number]) {
    if (!goal || disabled || !c?.setStageStatus) return;
    const key = `${goal.roomId}:${goal.goalId}:${task.metadata?.stageId}`;
    if (resumingRef.current.has(key) || deployingRef.current.has(key)) return;
    try {
      const accepted = acceptGroupGoalTaskDelivery(goal, task);
      const stage = accepted.stages.find((item) => item.id === task.metadata?.stageId)!;
      c.setStageStatus(stage.id, 'done', stage.note);
      setError('');
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    }
  }
  async function collectTeam() {
    if (!teamDelivery || !tasksController || collecting || disabled) return;
    setCollecting(true);
    try {
      await Promise.all(teamDelivery.taskIds.map((id) => tasksController.acknowledgeTask(id)));
    } catch (cause) {
      if (alive.current) setError(formatBotUserError(cause, language));
    } finally {
      if (alive.current) setCollecting(false);
    }
  }
  async function sendPrompt(pivot: boolean) {
    if (disabled || busy || sendingRef.current || !onSendPrompt || !c) return;
    sendingRef.current = true;
    setSending(true);
    setError('');
    const submittedGoalId = goalId;
    try {
      const prompt = pivot
        ? c.buildStrategyPivotPrompt(language)
        : c.buildGoalGrillPrompt(language);
      const result = await onSendPrompt(prompt);
      if (!alive.current || currentGoalId.current !== submittedGoalId) return;
      if (result === false) setError(t.sendFailed);
      else if (pivot) c.dismissStagnation();
    } catch (cause) {
      if (alive.current && currentGoalId.current === submittedGoalId)
        setError(formatBotUserError(cause, language) || t.sendFailed);
    } finally {
      sendingRef.current = false;
      if (alive.current) setSending(false);
    }
  }
  return (
    <section className="bot-group-task-board" aria-label={`${t.taskBoard} · ${roomName}`}>
      <div className="bot-group-task-board-bar">
        {goal ? (
          <>
            <button
              type="button"
              className="bot-group-goal-toggle"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronDown size={13} aria-hidden="true" />
              <span>{goal.title}</span>
            </button>
            <span className="bot-group-goal-progress">
              {done}/{goal.stages.length}
            </span>
            <button
              type="button"
              className="bot-icon-button"
              aria-label={t.clearGoal}
              title={t.clearGoal}
              disabled={disabled}
              onClick={() => {
                c.clearGoal();
                setError('');
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="bot-group-goal-action"
            disabled={disabled}
            aria-expanded={editingGoal}
            onClick={() => setEditingGoal((value) => !value)}
          >
            <Plus size={13} aria-hidden="true" />
            {t.setGroupGoal}
          </button>
        )}
        <button
          type="button"
          className="bot-group-goal-action"
          disabled={promptDisabled || !onSendPrompt}
          onClick={() => {
            void sendPrompt(false);
          }}
        >
          {t.goalGrill}
        </button>
      </div>
      {!goal && editingGoal && (
        <form className="bot-group-form" onSubmit={createGoal}>
          <input
            autoFocus
            aria-label={t.groupGoal}
            placeholder={t.groupGoal}
            value={title}
            disabled={disabled}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            aria-label={t.successCriteria}
            placeholder={`${t.successCriteria} · ${t.criteriaHint}`}
            rows={2}
            value={criteria}
            disabled={disabled}
            onChange={(event) => setCriteria(event.target.value)}
          />
          <div className="bot-group-form-actions">
            <button
              type="submit"
              className="bot-group-goal-action"
              disabled={disabled || !title.trim()}
            >
              {t.save}
            </button>
            <button
              type="button"
              className="bot-group-goal-action"
              disabled={disabled}
              onClick={() => {
                setEditingGoal(false);
                setTitle('');
                setCriteria('');
              }}
            >
              {t.cancel}
            </button>
          </div>
        </form>
      )}
      {goal && (
        <div id={listId} hidden={!expanded}>
          {expanded && (
            <>
              {editingCriteria ? (
                <form
                  className="bot-group-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (disabled) return;
                    c.setCriteria(parseCriteria());
                    setEditingCriteria(false);
                  }}
                >
                  <textarea
                    autoFocus
                    aria-label={t.successCriteria}
                    placeholder={t.criteriaHint}
                    rows={2}
                    value={criteria}
                    disabled={disabled}
                    onChange={(event) => setCriteria(event.target.value)}
                  />
                  <div className="bot-group-form-actions">
                    <button type="submit" className="bot-group-goal-action" disabled={disabled}>
                      {t.save}
                    </button>
                    <button
                      type="button"
                      className="bot-group-goal-action"
                      onClick={() => setEditingCriteria(false)}
                    >
                      {t.cancel}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="bot-group-goal-action"
                    aria-label={t.editCriteria}
                    disabled={disabled}
                    onClick={() => {
                      setCriteria(goal.criteria.join('\n'));
                      setEditingCriteria(true);
                    }}
                  >
                    {t.successCriteria}
                  </button>
                  {goal.criteria.length > 0 && (
                    <ul className="bot-group-stage-list" aria-label={t.successCriteria}>
                      {goal.criteria.map((criterion, index) => (
                        <li key={index}>{criterion}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <ul className="bot-group-stage-list">
                {goal.stages.map((stage, index) => {
                  const stageTasks = groupGoalStageSnapshots(goal, stage.id, roomTasks);
                  const liveTask = groupGoalStageLiveTask(goal, stage.id, stageTasks);
                  const delivery =
                    liveTask?.status === 'completed' && liveTask.delivery ? liveTask : undefined;
                  const pendingApprovals = stageTasks
                    .filter((task) => ['awaiting_approval', 'paused'].includes(task.status))
                    .flatMap((task) =>
                      task.approvals
                        .filter((approval) => !approval.decision)
                        .map((approval) => (
                          <BotTaskApprovalCard
                            key={`${task.id}:${approval.id}`}
                            task={task}
                            approval={approval}
                            language={language}
                            controller={tasksController!}
                          />
                        ))
                    );
                  const pausedTask =
                    liveTask?.status === 'paused'
                      ? groupGoalPausedStageTask(goal, stage.id, roomTasks)
                      : undefined;
                  const live = !!liveTask;
                  const waiting = goal.stages
                    .slice(0, index)
                    .some((item) => item.status !== 'done');
                  return (
                    <li key={stage.id} data-status={stage.status}>
                      <button
                        type="button"
                        className="bot-group-stage-status"
                        disabled={disabled || hosted}
                        aria-label={`${stage.title}: ${stageLabels[stage.status]}`}
                        title={stageLabels[stage.status]}
                        onClick={() => c.cycleStageStatus(stage.id)}
                      >
                        {stage.status === 'done' ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Circle size={14} aria-hidden="true" />
                        )}
                      </button>
                      <span className="bot-group-stage-title">{stage.title}</span>
                      {stage.ownerBot && (
                        <span className="bot-group-stage-owner">
                          {ownerOptions.find((member) => member.id === stage.ownerBot)?.label ??
                            stage.ownerBot}
                        </span>
                      )}
                      {hosted && stage.status !== 'done' && (
                        <>
                          {pausedTask ? (
                            // Restart recovery: the original task waits here and resumes in
                            // place; approvals above must be resolved before it can run.
                            <div
                              className="bot-group-stage-paused"
                              role="status"
                              data-task-id={pausedTask.id}
                            >
                              <span>
                                {language === 'zh'
                                  ? '等你恢复 · 原任务保留'
                                  : 'Waiting for you to resume · original task kept'}
                              </span>
                              {pausedTask.resumeHint && <p>{pausedTask.resumeHint}</p>}
                              <button
                                type="button"
                                className="bot-group-goal-action"
                                aria-label={`${language === 'zh' ? '恢复阶段' : 'Resume stage'}: ${stage.title}`}
                                disabled={
                                  disabled ||
                                  busy ||
                                  waiting ||
                                  pendingApprovals.length > 0 ||
                                  !tasksController?.resumeTask ||
                                  resuming.includes(`${goal.roomId}:${goal.goalId}:${stage.id}`)
                                }
                                onClick={() => void resumeStage(pausedTask)}
                              >
                                {language === 'zh' ? '恢复阶段' : 'Resume stage'}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="bot-group-goal-action"
                              aria-label={`${language === 'zh' ? '部署阶段' : 'Deploy stage'}: ${stage.title}`}
                              disabled={
                                disabled ||
                                busy ||
                                waiting ||
                                live ||
                                stage.status === 'in_progress' ||
                                deploying.includes(`${goal.roomId}:${goal.goalId}:${stage.id}`)
                              }
                              onClick={() => void deployStage(stage.id)}
                            >
                              {language === 'zh' ? '部署阶段' : 'Deploy stage'}
                            </button>
                          )}
                          {!waiting && !disabled && pendingApprovals}
                          {delivery && (
                            <div>
                              <div className="bot-task-badges">
                                <BotTaskOutcomeBadges task={delivery} language={language} />
                              </div>
                              <p>{delivery.delivery!.summary}</p>
                              {delivery.delivery!.artifacts.map((path) => (
                                <p key={path}>{path}</p>
                              ))}
                              <button
                                type="button"
                                className="bot-group-goal-action"
                                aria-label={`${language === 'zh' ? '验收阶段' : 'Accept stage'}: ${stage.title}`}
                                disabled={disabled || waiting}
                                onClick={() => acceptStage(delivery)}
                              >
                                {language === 'zh' ? '验收阶段' : 'Accept stage'}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        className="bot-group-stage-remove"
                        disabled={disabled}
                        aria-label={`${t.removeStage}: ${stage.title}`}
                        onClick={() => c.removeStage(stage.id)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <form className="bot-group-goal-form bot-group-member-controls" onSubmit={addStage}>
                <Plus size={13} aria-hidden="true" />
                <input
                  aria-label={t.addStage}
                  placeholder={t.addStage}
                  value={stageTitle}
                  disabled={disabled}
                  onChange={(event) => setStageTitle(event.target.value)}
                />
                <select
                  className="bot-group-goal-action"
                  aria-label={t.stageOwner}
                  value={ownerOptions.some((member) => member.id === stageOwner) ? stageOwner : ''}
                  disabled={disabled}
                  onChange={(event) => setStageOwner(event.target.value)}
                >
                  <option value="">{t.unassignedOwner}</option>
                  {ownerOptions.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="bot-group-goal-action"
                  disabled={disabled || !stageTitle.trim()}
                >
                  {t.addStage}
                </button>
              </form>
              {teamDelivery && (
                <section
                  role="status"
                  aria-label={language === 'zh' ? '团队交付' : 'Team delivery'}
                >
                  <p className="bot-group-goal-summary">{teamDelivery.summary}</p>
                  <ul aria-label={language === 'zh' ? '团队产物' : 'Team artifacts'}>
                    {teamDelivery.artifacts.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="bot-group-goal-action"
                    disabled={disabled || collecting || collected}
                    onClick={() => void collectTeam()}
                  >
                    {collected
                      ? language === 'zh'
                        ? '团队成果已签收'
                        : 'Team results collected'
                      : language === 'zh'
                        ? '签收团队成果'
                        : 'Collect team results'}
                  </button>
                </section>
              )}
              {evidenceError && (
                <p role="status" className="bot-error">
                  {evidenceError}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {goal?.status === 'stagnated' && (
        <div
          role="status"
          aria-label={t.strategyPivotGuard}
          className="bot-group-stagnation-banner"
        >
          <div>
            <strong>{t.strategyPivotGuard}</strong>
            <p>{groupStagnationText(goal.stagnationReason, language)}</p>
          </div>
          <button
            type="button"
            className="bot-group-goal-action"
            disabled={promptDisabled || !onSendPrompt}
            onClick={() => {
              void sendPrompt(true);
            }}
          >
            {t.pivotStrategy}
          </button>
        </div>
      )}
      {c.conflict && (
        <p role="status" className="bot-error">
          {t.goalConflict}
        </p>
      )}
      {error && (
        <p role="alert" className="bot-error">
          {error}
        </p>
      )}
      {tasksController?.error && (
        <p role="alert" className="bot-error">
          {tasksController.error}
        </p>
      )}
    </section>
  );
}
