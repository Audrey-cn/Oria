"""NewCC desktop wire extensions. Nested provider/queue/archive snapshots remain producer owned;
request and result envelopes keep an explicit, closed set of field names.
"""
from __future__ import annotations
from .base import JsonValue, Params, Result, Payload
from .registry import METHODS, MethodContract, method, event

class NewccApprovalListParams(Params):
    profile: JsonValue = None

    session_id: JsonValue = None
class NewccApprovalListResult(Result):
    approvals: JsonValue = None

method('approval.list', params=NewccApprovalListParams, result=NewccApprovalListResult)

_ExistingNewccApprovalRespond = METHODS['approval.respond']
class NewccApprovalRespondParams(_ExistingNewccApprovalRespond.params):
    approval_id: JsonValue = None
    profile: JsonValue = None

class NewccApprovalRespondResult(_ExistingNewccApprovalRespond.result):
    pass

METHODS['approval.respond'] = MethodContract('approval.respond', NewccApprovalRespondParams, NewccApprovalRespondResult, _ExistingNewccApprovalRespond.doc)

class NewccMessagingGatewayRestartParams(Params):
    generation: JsonValue = None
    platform_id: JsonValue = None

    profile: JsonValue = None
class NewccMessagingGatewayRestartResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.gateway.restart', params=NewccMessagingGatewayRestartParams, result=NewccMessagingGatewayRestartResult)

class NewccMessagingPairingApproveParams(Params):
    platform: JsonValue = None
    request_id: JsonValue = None
    user_id: JsonValue = None

    profile: JsonValue = None
class NewccMessagingPairingApproveResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.pairing.approve', params=NewccMessagingPairingApproveParams, result=NewccMessagingPairingApproveResult)

class NewccMessagingPairingListParams(Params):

    profile: JsonValue = None
class NewccMessagingPairingListResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.pairing.list', params=NewccMessagingPairingListParams, result=NewccMessagingPairingListResult)

class NewccMessagingPairingRevokeParams(Params):
    platform: JsonValue = None
    user_id: JsonValue = None

    profile: JsonValue = None
class NewccMessagingPairingRevokeResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.pairing.revoke', params=NewccMessagingPairingRevokeParams, result=NewccMessagingPairingRevokeResult)

class NewccMessagingPlatformsListParams(Params):

    profile: JsonValue = None
class NewccMessagingPlatformsListResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.platforms.list', params=NewccMessagingPlatformsListParams, result=NewccMessagingPlatformsListResult)

class NewccMessagingPlatformsTestParams(Params):
    platform_id: JsonValue = None

    profile: JsonValue = None
class NewccMessagingPlatformsTestResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.platforms.test', params=NewccMessagingPlatformsTestParams, result=NewccMessagingPlatformsTestResult)

class NewccMessagingPlatformsUpdateParams(Params):

    clear_fields: JsonValue = None
    enabled: JsonValue = None
    fields: JsonValue = None
    platform_id: JsonValue = None
    profile: JsonValue = None
class NewccMessagingPlatformsUpdateResult(Result):

    advanced: JsonValue = None
    approved: JsonValue = None
    configured: JsonValue = None
    description: JsonValue = None
    docs_url: JsonValue = None
    enabled: JsonValue = None
    env_path: JsonValue = None
    env_vars: JsonValue = None
    error_message: JsonValue = None
    fields: JsonValue = None
    gateway_running: JsonValue = None
    gateway_start_command: JsonValue = None
    generation: JsonValue = None
    help: JsonValue = None
    id: JsonValue = None
    is_password: JsonValue = None
    is_set: JsonValue = None
    key: JsonValue = None
    label: JsonValue = None
    message: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    pending: JsonValue = None
    pending_pairing_count: JsonValue = None
    pid: JsonValue = None
    platform: JsonValue = None
    platforms: JsonValue = None
    profile: JsonValue = None
    prompt: JsonValue = None
    request_id: JsonValue = None
    required: JsonValue = None
    required_env: JsonValue = None
    restart_generation: JsonValue = None
    start_time: JsonValue = None
    state: JsonValue = None
    updated_at: JsonValue = None
    url: JsonValue = None
    user: JsonValue = None
    user_id: JsonValue = None
    user_name: JsonValue = None
method('messaging.platforms.update', params=NewccMessagingPlatformsUpdateParams, result=NewccMessagingPlatformsUpdateResult)

class NewccModelAdvancedParams(Params):

    profile: JsonValue = None
class NewccModelAdvancedResult(Result):
    auxiliary: JsonValue = None
    moa: JsonValue = None
    profile: JsonValue = None

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.advanced', params=NewccModelAdvancedParams, result=NewccModelAdvancedResult)

class NewccModelAuthCancelParams(Params):

    attempt_id: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelAuthCancelResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.auth.cancel', params=NewccModelAuthCancelParams, result=NewccModelAuthCancelResult)

class NewccModelAuthCompleteParams(Params):

    attempt_id: JsonValue = None
    authorization_code: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelAuthCompleteResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.auth.complete', params=NewccModelAuthCompleteParams, result=NewccModelAuthCompleteResult)

class NewccModelAuthStartParams(Params):

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelAuthStartResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.auth.start', params=NewccModelAuthStartParams, result=NewccModelAuthStartResult)

class NewccModelAuthStatusParams(Params):

    attempt_id: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelAuthStatusResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.auth.status', params=NewccModelAuthStatusParams, result=NewccModelAuthStatusResult)

class NewccModelCustomDeleteParams(Params):
    confirm: JsonValue = None
    revision: JsonValue = None

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelCustomDeleteResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.custom.delete', params=NewccModelCustomDeleteParams, result=NewccModelCustomDeleteResult)

class NewccModelCustomPreflightDeleteParams(Params):

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelCustomPreflightDeleteResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.custom.preflight_delete', params=NewccModelCustomPreflightDeleteParams, result=NewccModelCustomPreflightDeleteResult)

class NewccModelCustomTestParams(Params):
    api_mode: JsonValue = None
    base_url: JsonValue = None
    default_model: JsonValue = None
    discovery: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    profile: JsonValue = None
    pass

class NewccModelCustomTestResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.custom.test', params=NewccModelCustomTestParams, result=NewccModelCustomTestResult)

class NewccModelCustomUpsertParams(Params):
    api_mode: JsonValue = None
    base_url: JsonValue = None
    default_model: JsonValue = None
    discovery: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    profile: JsonValue = None
    provider: str | None = None
    pass

class NewccModelCustomUpsertResult(Result):
    provider: JsonValue = None

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.custom.upsert', params=NewccModelCustomUpsertParams, result=NewccModelCustomUpsertResult)

class VaultInvalidateParams(Params):
    profile: str | None = None

class VaultInvalidateResult(Result):
    ok: bool

method("vault.invalidate_profile", params=VaultInvalidateParams, result=VaultInvalidateResult)

_ExistingNewccModelDisconnect = METHODS['model.disconnect']
class NewccModelDisconnectParams(_ExistingNewccModelDisconnect.params):
    vault_backed: bool = False
    slug: str | None = None

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelDisconnectResult(_ExistingNewccModelDisconnect.result):
    profile: JsonValue = None

METHODS['model.disconnect'] = MethodContract('model.disconnect', NewccModelDisconnectParams, NewccModelDisconnectResult, _ExistingNewccModelDisconnect.doc)

_ExistingNewccModelOptions = METHODS['model.options']
class NewccModelOptionsParams(_ExistingNewccModelOptions.params):
    pass

class NewccModelOptionsResult(_ExistingNewccModelOptions.result):
    profile: JsonValue = None

METHODS['model.options'] = MethodContract('model.options', NewccModelOptionsParams, NewccModelOptionsResult, _ExistingNewccModelOptions.doc)

class NewccModelProfileCopyParams(Params):

    providers: JsonValue = None
    source_profile: JsonValue = None
    target_profile: JsonValue = None
class NewccModelProfileCopyResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.profile.copy', params=NewccModelProfileCopyParams, result=NewccModelProfileCopyResult)

class NewccModelProfileCopyPreflightParams(Params):

    providers: JsonValue = None
    source_profile: JsonValue = None
    target_profile: JsonValue = None
class NewccModelProfileCopyPreflightResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.profile.copy_preflight', params=NewccModelProfileCopyPreflightParams, result=NewccModelProfileCopyPreflightResult)

class NewccModelProviderTestParams(Params):

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelProviderTestResult(Result):

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    provider: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    status: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.provider.test', params=NewccModelProviderTestParams, result=NewccModelProviderTestResult)

_ExistingNewccModelSaveKey = METHODS['model.save_key']
class NewccModelSaveKeyParams(_ExistingNewccModelSaveKey.params):
    vault_backed: bool = False
    slug: str | None = None

    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelSaveKeyResult(_ExistingNewccModelSaveKey.result):
    profile: JsonValue = None

METHODS['model.save_key'] = MethodContract('model.save_key', NewccModelSaveKeyParams, NewccModelSaveKeyResult, _ExistingNewccModelSaveKey.doc)

class NewccModelSessionRepairParams(Params):
    provider: JsonValue = None
    session_id: JsonValue = None

    profile: JsonValue = None
class NewccModelSessionRepairResult(Result):
    model: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
    session_id: JsonValue = None
    status: JsonValue = None

    api: JsonValue = None
    api_mode: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    base_url: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    message: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.session.repair', params=NewccModelSessionRepairParams, result=NewccModelSessionRepairResult)

class NewccModelSetParams(Params):
    confirm_expensive_model: JsonValue = None
    scope: JsonValue = None
    session_id: JsonValue = None

    model: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
class NewccModelSetResult(Result):
    api_mode: JsonValue = None
    base_url: JsonValue = None
    confirm_message: JsonValue = None
    confirm_required: JsonValue = None
    confirmation_required: JsonValue = None
    deferred: JsonValue = None
    message: JsonValue = None
    model: JsonValue = None
    outcome: JsonValue = None
    persisted: JsonValue = None
    profile: JsonValue = None
    provider: JsonValue = None
    scope: JsonValue = None
    session_info: JsonValue = None
    status: JsonValue = None
    switch_count: JsonValue = None
    warning: JsonValue = None

    api: JsonValue = None
    attempt_id: JsonValue = None
    authenticated: JsonValue = None
    authorization_url: JsonValue = None
    automation_count: JsonValue = None
    auxiliary: JsonValue = None
    auxiliary_count: JsonValue = None
    cancelled: JsonValue = None
    checkedAt: JsonValue = None
    complete: JsonValue = None
    continuous_sync: JsonValue = None
    default_model: JsonValue = None
    deleted: JsonValue = None
    disconnected: JsonValue = None
    discover_models: JsonValue = None
    discovery: JsonValue = None
    expires_at: JsonValue = None
    expires_in: JsonValue = None
    fallback_count: JsonValue = None
    fallbacks: JsonValue = None
    generation: JsonValue = None
    kind: JsonValue = None
    models: JsonValue = None
    name: JsonValue = None
    ok: JsonValue = None
    owner_id: JsonValue = None
    persist: JsonValue = None
    poll: JsonValue = None
    profile_default: JsonValue = None
    profile_home: JsonValue = None
    providers: JsonValue = None
    reachable: JsonValue = None
    requires_confirmation: JsonValue = None
    revision: JsonValue = None
    session_count: JsonValue = None
    slug: JsonValue = None
    started: JsonValue = None
    transport: JsonValue = None
    user_code: JsonValue = None
method('model.set', params=NewccModelSetParams, result=NewccModelSetResult)

class NewccNewccProfilesActiveGetParams(Params):
    pass

class NewccNewccProfilesActiveGetResult(Result):
    active: JsonValue = None

method('newcc.profiles.active.get', params=NewccNewccProfilesActiveGetParams, result=NewccNewccProfilesActiveGetResult)

class NewccNewccProfilesActiveSetParams(Params):
    profile: JsonValue = None

class NewccNewccProfilesActiveSetResult(Result):
    active: JsonValue = None

method('newcc.profiles.active.set', params=NewccNewccProfilesActiveSetParams, result=NewccNewccProfilesActiveSetResult)

class NewccNewccProfilesCatalogParams(Params):
    pass

class NewccNewccProfilesCatalogResult(Result):
    profiles: JsonValue = None

method('newcc.profiles.catalog', params=NewccNewccProfilesCatalogParams, result=NewccNewccProfilesCatalogResult)

class NewccNewccProfilesDeleteParams(Params):
    profile: JsonValue = None

class NewccNewccProfilesDeleteResult(Result):
    name: JsonValue = None
    path: JsonValue = None

method('newcc.profiles.delete', params=NewccNewccProfilesDeleteParams, result=NewccNewccProfilesDeleteResult)

class NewccNewccProfilesExportParams(Params):
    output_path: JsonValue = None
    profile: JsonValue = None

class NewccNewccProfilesExportResult(Result):
    path: JsonValue = None

method('newcc.profiles.export', params=NewccNewccProfilesExportParams, result=NewccNewccProfilesExportResult)

class NewccNewccProfilesImportParams(Params):
    archive_path: JsonValue = None
    name: JsonValue = None

class NewccNewccProfilesImportResult(Result):
    profile: JsonValue = None

method('newcc.profiles.import', params=NewccNewccProfilesImportParams, result=NewccNewccProfilesImportResult)

class NewccNewccProfilesRenameParams(Params):
    new_name: JsonValue = None
    profile: JsonValue = None

class NewccNewccProfilesRenameResult(Result):
    profile: JsonValue = None

method('newcc.profiles.rename', params=NewccNewccProfilesRenameParams, result=NewccNewccProfilesRenameResult)

class NewccNewccProfilesSoulGetParams(Params):
    profile: JsonValue = None

class NewccNewccProfilesSoulGetResult(Result):
    content: JsonValue = None
    exists: JsonValue = None
    profile: JsonValue = None

method('newcc.profiles.soul.get', params=NewccNewccProfilesSoulGetParams, result=NewccNewccProfilesSoulGetResult)

class NewccNewccProfilesSoulSetParams(Params):
    content: JsonValue = None
    profile: JsonValue = None

class NewccNewccProfilesSoulSetResult(Result):
    content: JsonValue = None
    profile: JsonValue = None

method('newcc.profiles.soul.set', params=NewccNewccProfilesSoulSetParams, result=NewccNewccProfilesSoulSetResult)

_ExistingNewccProjectsDiscoverRepos = METHODS['projects.discover_repos']
class NewccProjectsDiscoverReposParams(_ExistingNewccProjectsDiscoverRepos.params):
    pass

class NewccProjectsDiscoverReposResult(_ExistingNewccProjectsDiscoverRepos.result):
    active_id: JsonValue = None
    project: JsonValue = None
    projects: JsonValue = None
    scoped_session_ids: JsonValue = None

METHODS['projects.discover_repos'] = MethodContract('projects.discover_repos', NewccProjectsDiscoverReposParams, NewccProjectsDiscoverReposResult, _ExistingNewccProjectsDiscoverRepos.doc)

_ExistingNewccProjectsProjectSessions = METHODS['projects.project_sessions']
class NewccProjectsProjectSessionsParams(_ExistingNewccProjectsProjectSessions.params):
    pass

class NewccProjectsProjectSessionsResult(_ExistingNewccProjectsProjectSessions.result):
    active_id: JsonValue = None
    projects: JsonValue = None
    scoped_session_ids: JsonValue = None

METHODS['projects.project_sessions'] = MethodContract('projects.project_sessions', NewccProjectsProjectSessionsParams, NewccProjectsProjectSessionsResult, _ExistingNewccProjectsProjectSessions.doc)

_ExistingNewccProjectsRecordRepos = METHODS['projects.record_repos']
class NewccProjectsRecordReposParams(_ExistingNewccProjectsRecordRepos.params):
    pass

class NewccProjectsRecordReposResult(_ExistingNewccProjectsRecordRepos.result):
    active_id: JsonValue = None
    project: JsonValue = None
    projects: JsonValue = None
    scoped_session_ids: JsonValue = None

METHODS['projects.record_repos'] = MethodContract('projects.record_repos', NewccProjectsRecordReposParams, NewccProjectsRecordReposResult, _ExistingNewccProjectsRecordRepos.doc)

class NewccProjectsResolveParams(Params):
    # Identity fields the projects.resolve handler requires (methods_projects.
    # _require_identity_fields) and the NewCC client always sends (projectParams).
    # R9N-D02: extra="forbid" used to reject them as "Extra inputs are not
    # permitted" before the handler ran.
    id: JsonValue = None
    is_auto: JsonValue = None
    path: JsonValue = None
    profile: JsonValue = None

class NewccProjectsResolveResult(Result):
    active_id: JsonValue = None
    is_auto: JsonValue = None
    profile: JsonValue = None
    project: JsonValue = None
    project_id: JsonValue = None
    projects: JsonValue = None
    root: JsonValue = None
    scoped_session_ids: JsonValue = None

method('projects.resolve', params=NewccProjectsResolveParams, result=NewccProjectsResolveResult)

_ExistingNewccProjectsTree = METHODS['projects.tree']
class NewccProjectsTreeParams(_ExistingNewccProjectsTree.params):
    pass

class NewccProjectsTreeResult(_ExistingNewccProjectsTree.result):
    project: JsonValue = None

METHODS['projects.tree'] = MethodContract('projects.tree', NewccProjectsTreeParams, NewccProjectsTreeResult, _ExistingNewccProjectsTree.doc)


_ExistingCommandDispatch = METHODS["command.dispatch"]
class NewccCommandDispatchResult(_ExistingCommandDispatch.result):
    goal: JsonValue = None
METHODS["command.dispatch"] = MethodContract("command.dispatch", _ExistingCommandDispatch.params, NewccCommandDispatchResult, _ExistingCommandDispatch.doc)

_ExistingSlashExec = METHODS["slash.exec"]
class NewccSlashExecResult(_ExistingSlashExec.result):
    goal: JsonValue = None
METHODS["slash.exec"] = MethodContract("slash.exec", _ExistingSlashExec.params, NewccSlashExecResult, _ExistingSlashExec.doc)


class NewccComposerRewriteParams(Params):
    profile: str | None = None
    session_id: str | None = None
    request_id: str
    input: str
    language: str = "en"
    provider: str | None = None
    model: str | None = None
    prefer_model: bool = False
    workspace_name: str | None = None
    git_branch: str | None = None
    recent_turns: JsonValue = None
    bot_role: str | None = None
    attachments: JsonValue = None


class NewccComposerRewriteResult(Result):
    suggestion: str | None = None
    error: str | None = None


class NewccComposerCancelParams(Params):
    profile: str | None = None
    request_id: str


class NewccComposerCancelResult(Result):
    status: str


method('composer.rewrite', params=NewccComposerRewriteParams, result=NewccComposerRewriteResult)
method('composer.rewrite.cancel', params=NewccComposerCancelParams, result=NewccComposerCancelResult)
