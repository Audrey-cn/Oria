import {
  record,
  requiredString,
  nullableString,
  optionalBoolean,
  optionalNonNegativeInteger,
  stringArray,
} from './capability-hub-parsers';

export interface OriaCoreCronJobSchedule {
  kind: string | null;
  expr: string | null;
  display: string | null;
}

export interface OriaCoreCronJob {
  id: string;
  name: string | null;
  prompt: string | null;
  schedule: OriaCoreCronJobSchedule | null;
  scheduleDisplay: string | null;
  enabled: boolean;
  deliver: string | null;
  model: string | null;
  provider: string | null;
  workdir: string | null;
  approvalPolicy?: 'deny' | null;
  terminalBackend?: string | null;
  lastRunAt: string | null;
  lastStatus?: string | null;
  lastError: string | null;
  canRunOncePaused?: boolean;
  lastDeliveryError?: string | null;
  nextRunAt: string | null;
  state: string | null;
  redelivery?: OriaCoreCronRedelivery | null;
}

export interface OriaCoreCronRedelivery {
  executionId: string;
  state: 'available' | 'pending' | 'delivered' | 'failed' | 'unknown';
}

function parseCronRedelivery(value: unknown, field: string): OriaCoreCronRedelivery | null {
  if (value === null || value === undefined) return null;
  const row = record(value, field);
  const state = requiredString(row.state, `${field}.state`);
  if (
    state !== 'available' &&
    state !== 'pending' &&
    state !== 'delivered' &&
    state !== 'failed' &&
    state !== 'unknown'
  ) {
    throw new Error(`Oria Core returned an invalid ${field}.state`);
  }
  return {
    executionId: requiredString(row.execution_id, `${field}.execution_id`),
    state,
  };
}

function parseCronSchedule(value: unknown, field: string): OriaCoreCronJobSchedule | null {
  if (value === null || value === undefined) return null;
  const row = record(value, field);
  return {
    kind: nullableString(row.kind, `${field}.kind`),
    expr: nullableString(row.expr, `${field}.expr`),
    display: nullableString(row.display, `${field}.display`),
  };
}

export function parseOriaCoreCronJobPayload(payload: unknown): OriaCoreCronJob {
  const row = record(payload, 'cron job');
  return {
    id: requiredString(row.id, 'cron job id'),
    name: nullableString(row.name, 'cron job name'),
    prompt: nullableString(row.prompt, 'cron job prompt'),
    schedule: parseCronSchedule(row.schedule, 'cron job schedule'),
    scheduleDisplay: nullableString(row.schedule_display, 'cron job schedule_display'),
    enabled: optionalBoolean(row.enabled, 'cron job enabled', false),
    deliver: nullableString(row.deliver, 'cron job deliver'),
    model: nullableString(row.model, 'cron job model'),
    provider: nullableString(row.provider, 'cron job provider'),
    workdir: nullableString(row.workdir, 'cron job workdir'),
    ...(row.terminal_backend !== undefined
      ? { terminalBackend: nullableString(row.terminal_backend, 'cron job terminal backend') }
      : {}),
    ...(row.approval_policy !== undefined
      ? { approvalPolicy: row.approval_policy === null ? null : 'deny' }
      : {}),
    lastRunAt: nullableString(row.last_run_at, 'cron job last_run_at'),
    ...(row.last_status !== undefined
      ? { lastStatus: nullableString(row.last_status, 'cron job last_status') }
      : {}),
    lastError: nullableString(row.last_error, 'cron job last_error'),
    ...(row.can_run_once_paused === true ? { canRunOncePaused: true } : {}),
    ...(row.last_delivery_error !== undefined
      ? {
          lastDeliveryError: nullableString(
            row.last_delivery_error,
            'cron job last_delivery_error'
          ),
        }
      : {}),
    nextRunAt: nullableString(row.next_run_at, 'cron job next_run_at'),
    state: nullableString(row.state, 'cron job state'),
    ...(row.redelivery !== undefined
      ? { redelivery: parseCronRedelivery(row.redelivery, 'cron job redelivery') }
      : {}),
  };
}

export function parseOriaCoreCronJobListPayload(payload: unknown): OriaCoreCronJob[] {
  if (!Array.isArray(payload)) throw new Error('Oria Core returned an invalid cron job list');
  return payload.map((entry) => parseOriaCoreCronJobPayload(entry));
}

export interface OriaCoreWebhookRoute {
  name: string;
  description: string;
  events: string[];
  deliver: string;
  deliverOnly: boolean;
  prompt: string;
  script: string;
  skills: string[];
  createdAt: string | null;
  url: string;
  secretSet: boolean;
  enabled: boolean;
}

export interface OriaCoreWebhooksCatalog {
  enabled: boolean;
  baseUrl: string;
  subscriptions: OriaCoreWebhookRoute[];
}

export function parseOriaCoreWebhookRoutePayload(
  payload: unknown,
  field: string = 'webhook route'
): OriaCoreWebhookRoute {
  const row = record(payload, field);
  return {
    name: requiredString(row.name, `${field}.name`),
    description: typeof row.description === 'string' ? row.description : '',
    events: stringArray(row.events, `${field}.events`),
    deliver: typeof row.deliver === 'string' ? row.deliver : 'log',
    deliverOnly: optionalBoolean(row.deliver_only, `${field}.deliver_only`, false),
    prompt: typeof row.prompt === 'string' ? row.prompt : '',
    script: typeof row.script === 'string' ? row.script : '',
    skills: stringArray(row.skills, `${field}.skills`),
    createdAt: nullableString(row.created_at, `${field}.created_at`),
    url: typeof row.url === 'string' ? row.url : '',
    secretSet: optionalBoolean(row.secret_set, `${field}.secret_set`, false),
    enabled: optionalBoolean(row.enabled, `${field}.enabled`, true),
  };
}

export function parseOriaCoreWebhooksCatalogPayload(payload: unknown): OriaCoreWebhooksCatalog {
  const row = record(payload, 'webhooks catalog');
  const subscriptions = row.subscriptions;
  if (!Array.isArray(subscriptions)) {
    throw new Error('Oria Core returned an invalid webhooks catalog');
  }
  return {
    enabled: optionalBoolean(row.enabled, 'webhooks catalog enabled', false),
    baseUrl: typeof row.base_url === 'string' ? row.base_url : '',
    subscriptions: subscriptions.map((entry, index) =>
      parseOriaCoreWebhookRoutePayload(entry, `webhook subscription[${index}]`)
    ),
  };
}

// ---------------------------------------------------------------------------
// Skills hub browse + install (GET/POST /api/skills/hub/*). Reads mirror the
// official SkillHub* types; installs return a background action to tail via
// GET /api/actions/:name/status.
// ---------------------------------------------------------------------------

export interface OriaCoreCronJobCreatePayload {
  prompt: string;
  schedule: string;
  deliver?: string;
  model?: string;
  provider?: string;
  name?: string;
  workdir?: string;
  approval_policy?: 'deny';
  terminal_backend?: string;
}

export interface OriaCoreCronJobUpdates {
  deliver?: string;
  enabled?: boolean;
  model?: string | null;
  name?: string;
  prompt?: string;
  provider?: string | null;
  schedule?: string;
  workdir?: string | null;
  approval_policy?: 'deny' | null;
  terminal_backend?: string | null;
}

export interface OriaCoreCronDeliveryTarget {
  id: string;
  name: string;
  homeTargetSet: boolean;
  homeEnvVar: string | null;
}

export interface OriaCoreAutomationBlueprintField {
  name: string;
  type: 'enum' | 'text' | 'time' | 'weekdays';
  label: string;
  default: string | null;
  options: string[];
  optional: boolean;
  strict: boolean;
  help: string;
}

export interface OriaCoreAutomationBlueprint {
  key: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  fields: OriaCoreAutomationBlueprintField[];
  command: string;
  appUrl: string;
}

export interface OriaCoreAutomationBlueprints {
  blueprints: OriaCoreAutomationBlueprint[];
}

export function parseOriaCoreCronDeliveryTargetListPayload(
  payload: unknown
): OriaCoreCronDeliveryTarget[] {
  const row = record(payload, 'cron delivery targets');
  const targets = row.targets;
  if (!Array.isArray(targets))
    throw new Error('Oria Core returned an invalid cron delivery targets list');
  return targets.map((entry, index) => {
    const target = record(entry, `cron delivery target[${index}]`);
    return {
      id: requiredString(target.id, `cron delivery target[${index}].id`),
      name: typeof target.name === 'string' ? target.name : '',
      homeTargetSet: optionalBoolean(
        target.home_target_set,
        `cron delivery target[${index}].home_target_set`,
        false
      ),
      homeEnvVar: nullableString(
        target.home_env_var,
        `cron delivery target[${index}].home_env_var`
      ),
    };
  });
}

export function parseOriaCoreAutomationBlueprintsPayload(
  payload: unknown
): OriaCoreAutomationBlueprints {
  const row = record(payload, 'automation blueprints');
  const blueprints = row.blueprints;
  if (!Array.isArray(blueprints))
    throw new Error('Oria Core returned an invalid automation blueprints list');
  return {
    blueprints: blueprints.map((entry, index) => {
      const blueprint = record(entry, `automation blueprint[${index}]`);
      const fields = blueprint.fields;
      if (!Array.isArray(fields)) {
        throw new Error(`Oria Core returned an invalid automation blueprint[${index}].fields`);
      }
      return {
        key: requiredString(blueprint.key, `automation blueprint[${index}].key`),
        title: typeof blueprint.title === 'string' ? blueprint.title : '',
        description: typeof blueprint.description === 'string' ? blueprint.description : '',
        category: typeof blueprint.category === 'string' ? blueprint.category : '',
        tags: stringArray(blueprint.tags, `automation blueprint[${index}].tags`),
        fields: fields.map((fieldEntry, fieldIndex) => {
          const field = record(fieldEntry, `automation blueprint[${index}].fields[${fieldIndex}]`);
          const type = field.type;
          return {
            name: requiredString(
              field.name,
              `automation blueprint[${index}].fields[${fieldIndex}].name`
            ),
            type:
              type === 'enum' || type === 'text' || type === 'time' || type === 'weekdays'
                ? type
                : 'text',
            label: typeof field.label === 'string' ? field.label : '',
            default: nullableString(
              field.default,
              `automation blueprint[${index}].fields[${fieldIndex}].default`
            ),
            options: stringArray(
              field.options,
              `automation blueprint[${index}].fields[${fieldIndex}].options`
            ),
            optional: optionalBoolean(
              field.optional,
              `automation blueprint[${index}].fields[${fieldIndex}].optional`,
              false
            ),
            strict: optionalBoolean(
              field.strict,
              `automation blueprint[${index}].fields[${fieldIndex}].strict`,
              true
            ),
            help: typeof field.help === 'string' ? field.help : '',
          };
        }),
        command: typeof blueprint.command === 'string' ? blueprint.command : '',
        appUrl: typeof blueprint.app_url === 'string' ? blueprint.app_url : '',
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// MCP mutation responses (test / enable / catalog install / OAuth).
// ---------------------------------------------------------------------------

export interface OriaCoreWebhookCreatePayload {
  name: string;
  description?: string;
  events?: string[];
  prompt?: string;
  skills?: string[];
  deliver?: string;
  deliverOnly?: boolean;
  deliverChatId?: string;
}

export interface OriaCoreWebhookCreateResponse extends OriaCoreWebhookRoute {
  secret: string;
}

export interface OriaCoreWebhookEnableResponse {
  ok: boolean;
  platform: string;
  enabled: boolean;
  needsRestart: boolean;
  restartAction: string | null;
  restartError: string | null;
  restartPid: number | null;
  restartStarted: boolean;
}

export function parseOriaCoreWebhookCreateResponsePayload(
  payload: unknown
): OriaCoreWebhookCreateResponse {
  const route = parseOriaCoreWebhookRoutePayload(payload, 'webhook create');
  const row = record(payload, 'webhook create');
  const secret = row.secret;
  if (typeof secret !== 'string' || !secret) {
    throw new Error('Oria Core returned an invalid webhook create secret');
  }
  return { ...route, secret };
}

export function parseOriaCoreWebhookEnableResponsePayload(
  payload: unknown
): OriaCoreWebhookEnableResponse {
  const row = record(payload, 'webhook enable');
  return {
    ok: optionalBoolean(row.ok, 'webhook enable ok', false),
    platform: typeof row.platform === 'string' ? row.platform : 'webhook',
    enabled: optionalBoolean(row.enabled, 'webhook enable enabled', false),
    needsRestart: optionalBoolean(row.needs_restart, 'webhook enable needs_restart', true),
    restartAction: nullableString(row.restart_action, 'webhook enable restart_action'),
    restartError: nullableString(row.restart_error, 'webhook enable restart_error'),
    restartPid:
      row.restart_pid === null || row.restart_pid === undefined
        ? null
        : optionalNonNegativeInteger(row.restart_pid, 'webhook enable restart_pid', 0),
    restartStarted: optionalBoolean(row.restart_started, 'webhook enable restart_started', false),
  };
}

// ---------------------------------------------------------------------------
// Curator + background action status.
// ---------------------------------------------------------------------------
