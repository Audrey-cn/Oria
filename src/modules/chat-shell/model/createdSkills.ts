import type { RunBlock } from '../../../entities/run';

export interface CreatedSkill {
  name: string;
}
export interface CreatedSkillDocument extends CreatedSkill {
  path: string;
  content: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function incomplete(payload: Record<string, unknown> | undefined): boolean {
  return Boolean(
    payload &&
    (payload.success === false ||
      payload.ok === false ||
      payload.error ||
      payload.staged === true ||
      payload.pending_id ||
      ['error', 'failed', 'pending', 'staged'].includes(String(payload.status)))
  );
}

export function collectCreatedSkills(blocks: readonly RunBlock[]): CreatedSkill[] {
  const skills = new Map<string, CreatedSkill>();
  for (const block of blocks) {
    const tool = block.toolName ?? block.title;
    if (block.kind !== 'tool' || block.status !== 'complete' || block.error) continue;
    if (tool !== 'create_skill' && tool !== 'skill_manage') continue;
    const result = block.result?.trim();
    if (!result) continue;
    let payload: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(result);
      payload = record(parsed);
    } catch {
      /* Older runtimes returned a plain text creation receipt. */
    }
    if (incomplete(payload)) continue;
    if (tool === 'skill_manage' && Array.isArray(block.input?.operations)) {
      if (payload?.success !== true || !Array.isArray(payload.results)) continue;
      const creates = new Set(
        block.input.operations.flatMap((value: unknown) => {
          const operation = record(value);
          return operation?.action === 'create' && typeof operation.name === 'string'
            ? [operation.name]
            : [];
        })
      );
      for (const value of payload.results) {
        const result = record(value);
        if (
          !result ||
          incomplete(result) ||
          result.action !== 'create' ||
          result.success !== true ||
          !creates.has(String(result.name))
        )
          continue;
        const name = String(result.name).trim();
        if (name && !/[\\/\r\n]/.test(name) && name !== '..') skills.set(name, { name });
      }
      continue;
    }
    if (tool === 'skill_manage' && block.input?.action !== 'create') continue;
    const successful =
      payload?.success === true ||
      payload?.ok === true ||
      payload?.status === 'success' ||
      /\b(?:created\s+(?:new\s+)?skill|skill\s+[^\n]*\bcreated)\b/i.test(result);
    if (
      !successful ||
      /\b(?:error|failed|already exists)\b/i.test(payload ? String(payload.message ?? '') : result)
    )
      continue;
    const name =
      payload?.name ?? payload?.skill_name ?? block.input?.name ?? block.input?.skill_name;
    if (typeof name !== 'string' || !name.trim() || /[\\/\r\n]/.test(name) || name.trim() === '..')
      continue;
    skills.set(name.trim(), { name: name.trim() });
  }
  return [...skills.values()];
}
