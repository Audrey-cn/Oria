"""NewCC session wire extensions."""
from __future__ import annotations
from typing import Literal
from .base import JsonValue, Params, Result, Payload
from .registry import METHODS, MethodContract, method, event
from .sessions import SessionListRow

class NewccSessionActivityTreeParams(Params):
    stored_session_id: JsonValue = None

    profile: JsonValue = None
class NewccSessionActivityTreeResult(Result):
    active: JsonValue = None
    child_session_ids: JsonValue = None
    live_session_ids: JsonValue = None
    reasons: JsonValue = None

method('session.activity.tree', params=NewccSessionActivityTreeParams, result=NewccSessionActivityTreeResult)

_ExistingNewccSessionArchive = METHODS['session.archive']
class NewccSessionArchiveParams(_ExistingNewccSessionArchive.params):
    pass

class NewccSessionArchiveResult(_ExistingNewccSessionArchive.result):
    session_id: JsonValue = None

METHODS['session.archive'] = MethodContract('session.archive', NewccSessionArchiveParams, NewccSessionArchiveResult, _ExistingNewccSessionArchive.doc)

_ExistingNewccSessionHistory = METHODS['session.history']
class NewccSessionHistoryParams(_ExistingNewccSessionHistory.params):
    page_limit: JsonValue = None
    before_row_id: JsonValue = None

class NewccSessionHistoryResult(_ExistingNewccSessionHistory.result):
    previous_cursor: int | None = None

METHODS['session.history'] = MethodContract('session.history', NewccSessionHistoryParams, NewccSessionHistoryResult, _ExistingNewccSessionHistory.doc)

_ExistingNewccSessionBranch = METHODS['session.branch']
class NewccSessionBranchParams(_ExistingNewccSessionBranch.params):
    anchor_row_id: JsonValue = None

class NewccSessionBranchResult(_ExistingNewccSessionBranch.result):
    cwd: JsonValue = None
    project_id: JsonValue = None
    workspace_kind: JsonValue = None

METHODS['session.branch'] = MethodContract('session.branch', NewccSessionBranchParams, NewccSessionBranchResult, _ExistingNewccSessionBranch.doc)

class NewccSessionBranchDiscardParams(Params):
    profile: str | None = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None

class NewccSessionBranchDiscardResult(Result):
    discarded: bool
    session_id: str | None = None
    stored_session_id: str | None = None

method('session.branch.discard', params=NewccSessionBranchDiscardParams, result=NewccSessionBranchDiscardResult)

_ExistingNewccSessionClose = METHODS['session.close']
class NewccSessionCloseParams(_ExistingNewccSessionClose.params):
    pass

class NewccSessionCloseResult(_ExistingNewccSessionClose.result):
    parked: JsonValue = None

METHODS['session.close'] = MethodContract('session.close', NewccSessionCloseParams, NewccSessionCloseResult, _ExistingNewccSessionClose.doc)

_ExistingNewccSessionCreate = METHODS['session.create']
class NewccSessionCreateParams(_ExistingNewccSessionCreate.params):

    managed_worktree_authorization: JsonValue = None
    project_id: JsonValue = None
    project_is_auto: JsonValue = None
    projectless_output_directory: JsonValue = None
    workspace_kind: JsonValue = None
class NewccSessionCreateResult(_ExistingNewccSessionCreate.result):
    cwd: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    workspace_kind: JsonValue = None

METHODS['session.create'] = MethodContract('session.create', NewccSessionCreateParams, NewccSessionCreateResult, _ExistingNewccSessionCreate.doc)

class NewccSessionExportParams(Params):
    profile: JsonValue = None
    session_id: JsonValue = None

class NewccSessionExportResult(Result):
    export: JsonValue = None

method('session.export', params=NewccSessionExportParams, result=NewccSessionExportResult)

class NewccSessionHandoffCancelParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffCancelResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.cancel', params=NewccSessionHandoffCancelParams, result=NewccSessionHandoffCancelResult)

class NewccSessionHandoffCommitParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffCommitResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.commit', params=NewccSessionHandoffCommitParams, result=NewccSessionHandoffCommitResult)

class NewccSessionHandoffListParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffListResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.list', params=NewccSessionHandoffListParams, result=NewccSessionHandoffListResult)

class NewccSessionHandoffPrepareParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffPrepareResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.prepare', params=NewccSessionHandoffPrepareParams, result=NewccSessionHandoffPrepareResult)

class NewccSessionHandoffReconcileParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffReconcileResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.reconcile', params=NewccSessionHandoffReconcileParams, result=NewccSessionHandoffReconcileResult)

class NewccSessionHandoffRollbackParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffRollbackResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.rollback', params=NewccSessionHandoffRollbackParams, result=NewccSessionHandoffRollbackResult)

class NewccSessionHandoffTombstoneParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffTombstoneResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.tombstone', params=NewccSessionHandoffTombstoneParams, result=NewccSessionHandoffTombstoneResult)

class NewccSessionHandoffWorkflowArchiveParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffWorkflowArchiveResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.workflow.archive', params=NewccSessionHandoffWorkflowArchiveParams, result=NewccSessionHandoffWorkflowArchiveResult)

class NewccSessionHandoffWorkflowRenameParams(Params):
    archived: JsonValue = None
    attachments: JsonValue = None
    goal: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    source_session_id: JsonValue = None
    stored_session_id: JsonValue = None
    target_profile: JsonValue = None
    title: JsonValue = None
    workflow_id: JsonValue = None

class NewccSessionHandoffWorkflowRenameResult(Result):
    handoff: JsonValue = None
    preview: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None
    target: JsonValue = None
    workflow: JsonValue = None

    cancelled: JsonValue = None
    context: JsonValue = None
    cwd: JsonValue = None
    handoff_context_json: JsonValue = None
    handoff_from_profile: JsonValue = None
    handoff_from_session_id: JsonValue = None
    handoff_id: JsonValue = None
    handoff_ordinal: JsonValue = None
    handoff_workflow_id: JsonValue = None
    handoffs: JsonValue = None
    info: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    recovery_required: JsonValue = None
    repaired: JsonValue = None
    rolled_back: JsonValue = None
    stored_session_id: JsonValue = None
    tombstone: JsonValue = None
    tombstones: JsonValue = None
    workflows: JsonValue = None
    workspace_kind: JsonValue = None
method('session.handoff.workflow.rename', params=NewccSessionHandoffWorkflowRenameParams, result=NewccSessionHandoffWorkflowRenameResult)

_ExistingNewccSessionList = METHODS['session.list']
class NewccSessionListParams(_ExistingNewccSessionList.params):
    archived: JsonValue = None

class NewccSessionListRow(SessionListRow):
    projectless_output_directory: str | None = None
    stored_session_id: str | None = None
    parent_session_id: str | None = None
    profile: str | None = None
    archived: bool = False
    pinned: bool = False
    workspace_kind: str | None = None
    project_id: str | None = None
    cwd: str | None = None
    semantic_archive: JsonValue = None
    workflow_id: str | None = None
    handoff_id: str | None = None
    handoff_from: JsonValue = None
    handoff_ordinal: int | None = None
    handoff_context: JsonValue = None
    provider_identity: JsonValue = None

class NewccSessionListResult(_ExistingNewccSessionList.result):
    sessions: list[NewccSessionListRow]

METHODS['session.list'] = MethodContract('session.list', NewccSessionListParams, NewccSessionListResult, _ExistingNewccSessionList.doc)

class NewccSessionMetadataUpdateParams(Params):
    profile: JsonValue = None
    pinned: JsonValue = None
    session_id: JsonValue = None
    title: JsonValue = None

class NewccSessionMetadataUpdateResult(Result):
    session: JsonValue = None

method('session.metadata.update', params=NewccSessionMetadataUpdateParams, result=NewccSessionMetadataUpdateResult)

class NewccSessionModeGetParams(Params):
    profile: JsonValue = None
    session_id: JsonValue = None

class NewccSessionModeGetResult(Result):
    execution_policy: JsonValue = None
    current_mode_id: str
    available_modes: list[JsonValue]

method('session.mode.get', params=NewccSessionModeGetParams, result=NewccSessionModeGetResult)

class NewccSessionTtlPermissionLease(Params):
    mode: Literal['ttl']
    expires_at: int

class NewccSessionTaskPermissionLease(Params):
    mode: Literal['until-task-end']

class NewccSessionModeSetParams(Params):
    bot_submission_id: str | None = None
    bot_permission_lease: NewccSessionTtlPermissionLease | NewccSessionTaskPermissionLease | None = None
    execution_policy: JsonValue = None
    profile: JsonValue = None
    mode_id: JsonValue = None
    session_id: JsonValue = None

class NewccSessionModeSetResult(NewccSessionModeGetResult):
    pass

method('session.mode.set', params=NewccSessionModeSetParams, result=NewccSessionModeSetResult)

class NewccSessionQueueEditParams(Params):
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueEditResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.edit', params=NewccSessionQueueEditParams, result=NewccSessionQueueEditResult)

class NewccSessionQueueEnqueueParams(Params):
    oria_queue_window: str | None = None
    oria_queue_context: str | None = None
    dispatch_when_idle: bool = False
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueEnqueueResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.enqueue', params=NewccSessionQueueEnqueueParams, result=NewccSessionQueueEnqueueResult)

class NewccSessionQueueListParams(Params):
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueListResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.list', params=NewccSessionQueueListParams, result=NewccSessionQueueListResult)

class NewccSessionQueueMoveParams(Params):
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueMoveResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.move', params=NewccSessionQueueMoveParams, result=NewccSessionQueueMoveResult)

class NewccSessionQueuePauseParams(Params):
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueuePauseResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.pause', params=NewccSessionQueuePauseParams, result=NewccSessionQueuePauseResult)

class NewccSessionQueueRemoveParams(Params):
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueRemoveResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.remove', params=NewccSessionQueueRemoveParams, result=NewccSessionQueueRemoveResult)

class NewccSessionQueueResumeParams(Params):
    oria_queue_window: str | None = None
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueResumeResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.resume', params=NewccSessionQueueResumeParams, result=NewccSessionQueueResumeResult)

class NewccSessionQueueSendNowParams(Params):
    oria_queue_window: str | None = None
    direction: JsonValue = None
    expected_revision: JsonValue = None
    idempotency_key: JsonValue = None
    profile: JsonValue = None
    queue_item_id: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    text: JsonValue = None

class NewccSessionQueueSendNowResult(Result):
    queue: JsonValue = None
    status: JsonValue = None

method('session.queue.send_now', params=NewccSessionQueueSendNowParams, result=NewccSessionQueueSendNowResult)

_ExistingNewccSessionResume = METHODS['session.resume']
class NewccSessionResumeParams(_ExistingNewccSessionResume.params):

    project_id: JsonValue = None
    project_is_auto: JsonValue = None
    projectless_output_directory: JsonValue = None
    workspace_kind: JsonValue = None
class NewccSessionResumeResult(_ExistingNewccSessionResume.result):
    cwd: str | None = None
    project_id: JsonValue = None
    projectless_output_directory: JsonValue = None
    workspace_kind: JsonValue = None

METHODS['session.resume'] = MethodContract('session.resume', NewccSessionResumeParams, NewccSessionResumeResult, _ExistingNewccSessionResume.doc)

class NewccSessionSemanticArchiveCancelParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveCancelResult(Result):
    cancelled: JsonValue = None
    logical_session_id: JsonValue = None

method('session.semantic_archive.cancel', params=NewccSessionSemanticArchiveCancelParams, result=NewccSessionSemanticArchiveCancelResult)

class NewccSessionSemanticArchiveCommitParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveCommitResult(Result):
    archive: JsonValue = None
    state: JsonValue = None

method('session.semantic_archive.commit', params=NewccSessionSemanticArchiveCommitParams, result=NewccSessionSemanticArchiveCommitResult)

class NewccSessionSemanticArchiveContinuationDiscardParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveContinuationDiscardResult(Result):
    discarded: bool
    session_id: str | None = None
    stored_session_id: str | None = None

method('session.semantic_archive.continuation.discard', params=NewccSessionSemanticArchiveContinuationDiscardParams, result=NewccSessionSemanticArchiveContinuationDiscardResult)

class NewccSessionSemanticArchiveContinueParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    model: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    source: JsonValue = None
    stored_session_id: JsonValue = None
    title: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveContinueResult(Result):
    archive_id: JsonValue = None
    continued_from_logical_session_id: JsonValue = None
    cwd: JsonValue = None
    info: JsonValue = None
    lossy: JsonValue = None
    messages: JsonValue = None
    project_id: JsonValue = None
    restored: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    title: JsonValue = None
    workspace_kind: JsonValue = None

method('session.semantic_archive.continue', params=NewccSessionSemanticArchiveContinueParams, result=NewccSessionSemanticArchiveContinueResult)

class NewccSessionSemanticArchiveCreateParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    operation_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveCreateResult(Result):
    diagnostics: JsonValue = None
    operation_id: JsonValue = None
    preview: JsonValue = None
    state: JsonValue = None
    warnings: JsonValue = None

method('session.semantic_archive.create', params=NewccSessionSemanticArchiveCreateParams, result=NewccSessionSemanticArchiveCreateResult)

class NewccSessionSemanticArchiveExportSourceParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveExportSourceResult(Result):
    export: JsonValue = None

method('session.semantic_archive.export_source', params=NewccSessionSemanticArchiveExportSourceParams, result=NewccSessionSemanticArchiveExportSourceResult)

class NewccSessionSemanticArchiveGetParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveGetResult(Result):
    archive: JsonValue = None
    preview: JsonValue = None
    state: JsonValue = None

method('session.semantic_archive.get', params=NewccSessionSemanticArchiveGetParams, result=NewccSessionSemanticArchiveGetResult)

class NewccSessionSemanticArchivePurgeDueParams(Params):
    archive_id: JsonValue = None
    batch_size: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    now: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchivePurgeDueResult(Result):
    result: JsonValue = None
    warnings: JsonValue = None

method('session.semantic_archive.purge_due', params=NewccSessionSemanticArchivePurgeDueParams, result=NewccSessionSemanticArchivePurgeDueResult)

class NewccSessionSemanticArchivePurgeSourceParams(Params):
    archive_id: JsonValue = None
    confirmed: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    now: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchivePurgeSourceResult(Result):
    result: JsonValue = None
    warnings: JsonValue = None

method('session.semantic_archive.purge_source', params=NewccSessionSemanticArchivePurgeSourceParams, result=NewccSessionSemanticArchivePurgeSourceResult)

class NewccSessionSemanticArchiveRetainSourceParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    retain: JsonValue = None
    session_id: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveRetainSourceResult(Result):
    archive: JsonValue = None
    state: JsonValue = None

method('session.semantic_archive.retain_source', params=NewccSessionSemanticArchiveRetainSourceParams, result=NewccSessionSemanticArchiveRetainSourceResult)

class NewccSessionSemanticArchiveSearchParams(Params):
    archive_id: JsonValue = None
    expected_version: JsonValue = None
    generation: JsonValue = None
    limit: JsonValue = None
    logical_session_id: JsonValue = None
    preview_token: JsonValue = None
    profile: JsonValue = None
    query: JsonValue = None
    session_id: JsonValue = None
    session_ids: JsonValue = None
    stored_session_id: JsonValue = None
    token: JsonValue = None

class NewccSessionSemanticArchiveSearchResult(Result):
    matches: JsonValue = None

method('session.semantic_archive.search', params=NewccSessionSemanticArchiveSearchParams, result=NewccSessionSemanticArchiveSearchResult)

_ExistingNewccSessionWorkspaceMove = METHODS['session.workspace.move']
class NewccSessionWorkspaceMoveParams(_ExistingNewccSessionWorkspaceMove.params):
    cwd: str | None = None
    project_id: JsonValue = None
    project_is_auto: JsonValue = None
    workspace_kind: JsonValue = None

class NewccSessionWorkspaceMoveResult(_ExistingNewccSessionWorkspaceMove.result):
    workspace_kind: str | None = None
    project_id: str | None = None
    projectless_output_directory: str | None = None
    pass

METHODS['session.workspace.move'] = MethodContract('session.workspace.move', NewccSessionWorkspaceMoveParams, NewccSessionWorkspaceMoveResult, _ExistingNewccSessionWorkspaceMove.doc)

class NewccSessionQueueUpdatedPayload(Payload):
    items: JsonValue = None
    pause_reason: JsonValue = None
    profile: JsonValue = None
    queue: JsonValue = None
    revision: JsonValue = None
    state: JsonValue = None
    stored_session_id: JsonValue = None

event('session.queue.updated', NewccSessionQueueUpdatedPayload)

class NewccSemanticArchiveProgressPayload(Payload):
    operation_id: str
    status: str
    error_kind: str | None = None

event('semantic_archive.progress', NewccSemanticArchiveProgressPayload)

class NewccApprovalRequestPayload(Payload):
    approval_id: str | None = None
    request_id: str | None = None
    command: str = ""
    description: str = ""
    choices: list[str] = []
    created_at: float | None = None
    expires_at: float | None = None
    status: str | None = None
    tool_id: str | None = None
    tool_name: str | None = None

event('approval.request', NewccApprovalRequestPayload)

class NewccApprovalResolvedPayload(NewccApprovalRequestPayload):
    approval_id: JsonValue = None
    choice: JsonValue = None
    reason: JsonValue = None
    session_key: JsonValue = None

event('approval.resolved', NewccApprovalResolvedPayload)

class NewccProjectsPathUpsertParams(Params):
    name: JsonValue = None
    label: JsonValue = None
    path: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None

class NewccProjectsPathUpsertResult(Result):
    project: JsonValue = None
    projects: JsonValue = None
    active_id: JsonValue = None
    removed: JsonValue = None
    ok: JsonValue = None

method('projects.path.upsert', params=NewccProjectsPathUpsertParams, result=NewccProjectsPathUpsertResult)

class NewccProjectsRenameParams(Params):
    # id/path/is_auto are the identity fields projects.rename requires
    # (_require_identity_fields) and the NewCC client sends (projectParams + name).
    # R9N-D02: extra="forbid" used to reject id/is_auto as extra inputs.
    id: JsonValue = None
    is_auto: JsonValue = None
    label: JsonValue = None
    name: JsonValue = None
    path: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None

class NewccProjectsRenameResult(Result):
    project: JsonValue = None
    projects: JsonValue = None
    active_id: JsonValue = None
    removed: JsonValue = None
    ok: JsonValue = None

method('projects.rename', params=NewccProjectsRenameParams, result=NewccProjectsRenameResult)

class NewccProjectsRemoveParams(Params):
    # id/path/is_auto are the identity fields projects.remove requires
    # (_require_identity_fields) and the NewCC client sends (projectParams).
    # R9N-D02: extra="forbid" used to reject id/is_auto as extra inputs.
    id: JsonValue = None
    is_auto: JsonValue = None
    path: JsonValue = None
    profile: JsonValue = None
    project_id: JsonValue = None

class NewccProjectsRemoveResult(Result):
    project: JsonValue = None
    projects: JsonValue = None
    active_id: JsonValue = None
    removed: JsonValue = None
    ok: JsonValue = None

method('projects.remove', params=NewccProjectsRemoveParams, result=NewccProjectsRemoveResult)

from .registry import SERVER_REQUESTS

class NewccClarifyRespondParams(Params):
    request_id: str
    answer: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccClarifyRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('clarify.respond', params=NewccClarifyRespondParams, result=NewccClarifyRespondResult)

class NewccClarifyRequestPayload(SERVER_REQUESTS['clarify'].params):
    request_id: str

event('clarify.request', NewccClarifyRequestPayload)

class NewccClarifyExpirePayload(Payload):
    request_id: str

event('clarify.expire', NewccClarifyExpirePayload)

class NewccSudoRespondParams(Params):
    request_id: str
    password: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccSudoRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('sudo.respond', params=NewccSudoRespondParams, result=NewccSudoRespondResult)

class NewccSudoRequestPayload(SERVER_REQUESTS['sudo'].params):
    request_id: str

event('sudo.request', NewccSudoRequestPayload)

class NewccSudoExpirePayload(Payload):
    request_id: str

event('sudo.expire', NewccSudoExpirePayload)

class NewccSecretRespondParams(Params):
    request_id: str
    value: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccSecretRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('secret.respond', params=NewccSecretRespondParams, result=NewccSecretRespondResult)

class NewccSecretRequestPayload(SERVER_REQUESTS['secret'].params):
    request_id: str

event('secret.request', NewccSecretRequestPayload)

class NewccSecretExpirePayload(Payload):
    request_id: str

event('secret.expire', NewccSecretExpirePayload)

class NewccTerminalReadRespondParams(Params):
    request_id: str
    text: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccTerminalReadRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('terminal.read.respond', params=NewccTerminalReadRespondParams, result=NewccTerminalReadRespondResult)

class NewccTerminalReadRequestPayload(SERVER_REQUESTS['terminal.read'].params):
    request_id: str

event('terminal.read.request', NewccTerminalReadRequestPayload)

class NewccTerminalReadExpirePayload(Payload):
    request_id: str

event('terminal.read.expire', NewccTerminalReadExpirePayload)

class NewccPreviewReadRespondParams(Params):
    request_id: str
    text: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccPreviewReadRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('preview.read.respond', params=NewccPreviewReadRespondParams, result=NewccPreviewReadRespondResult)

class NewccPreviewReadRequestPayload(SERVER_REQUESTS['preview.read'].params):
    request_id: str

event('preview.read.request', NewccPreviewReadRequestPayload)

class NewccPreviewReadExpirePayload(Payload):
    request_id: str

event('preview.read.expire', NewccPreviewReadExpirePayload)

class NewccPreviewActRespondParams(Params):
    request_id: str
    text: str

class NewccPreviewActRespondResult(Result):
    status: Literal["ok", "expired"]

method('preview.act.respond', params=NewccPreviewActRespondParams, result=NewccPreviewActRespondResult)

class NewccPreviewActRequestPayload(Payload):
    request_id: str
    action: Literal["inspect_page", "fill_draft", "submit_form"]
    ref: str | None = None
    text: str | None = None

event('preview.act.request', NewccPreviewActRequestPayload)
event('preview.act.expire', NewccPreviewReadExpirePayload)

class NewccWindowReadRespondParams(Params):
    request_id: str
    text: JsonValue = None
    question_id: str | None = None
    session_id: str | None = None

class NewccWindowReadRespondResult(Result):
    status: str
    remaining: list[str] | None = None

method('window.read.respond', params=NewccWindowReadRespondParams, result=NewccWindowReadRespondResult)

class NewccWindowReadRequestPayload(SERVER_REQUESTS['window.read'].params):
    request_id: str

event('window.read.request', NewccWindowReadRequestPayload)

class NewccWindowReadExpirePayload(Payload):
    request_id: str

event('window.read.expire', NewccWindowReadExpirePayload)

_ResumeContract = METHODS["session.resume"]
class NewccSessionResumeWithPendingResult(_ResumeContract.result):
    pending_approval: JsonValue = None
    pending_clarify: JsonValue = None
METHODS["session.resume"] = MethodContract("session.resume", _ResumeContract.params, NewccSessionResumeWithPendingResult, _ResumeContract.doc)
