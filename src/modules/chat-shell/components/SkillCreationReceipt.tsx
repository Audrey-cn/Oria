import { useEffect, useRef, useState } from 'react';
import type { CreatedSkill, CreatedSkillDocument } from '../model/createdSkills';

export function SkillCreationReceipt({
  skill,
  language,
  profile,
  onOpenPreview,
  onOpenSkillPreview,
  undone: alreadyUndone = false,
  onUndone,
}: {
  skill: CreatedSkill;
  language: 'zh' | 'en';
  profile: string | null;
  onOpenPreview?: (path: string) => void;
  onOpenSkillPreview?: (skill: CreatedSkillDocument) => void;
  undone?: boolean;
  onUndone?: () => void;
}) {
  const [pending, setPending] = useState<'view' | 'undo' | null>(null);
  const [locallyUndone, setUndone] = useState(false);
  const undone = alreadyUndone || locallyUndone;
  const [error, setError] = useState('');
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const zh = language === 'zh';
  const run = async (action: 'view' | 'undo') => {
    if (busy.current || undone) return;
    busy.current = true;
    setPending(action);
    setError('');
    try {
      if (action === 'undo') {
        const result = await window.electronAPI.oriaCore.deleteLocalSkill({
          profile,
          name: skill.name,
        });
        if (!mounted.current) return;
        if (!result.ok) {
          const msg = result.message || '';
          if (/not\s*found|enoent|no such/i.test(msg)) {
            setUndone(true);
            onUndone?.();
            return;
          }
          throw new Error(msg || (zh ? '撤销失败' : 'Undo failed'));
        }
        setUndone(true);
        onUndone?.();
      } else {
        const detail = await window.electronAPI.oriaCore.getHubSkillDetail({
          profile,
          name: skill.name,
        });
        if (!mounted.current) return;
        if (!detail.path) throw new Error(zh ? '找不到技能文件' : 'Skill file was not found');
        if (onOpenSkillPreview) onOpenSkillPreview(detail);
        else onOpenPreview?.(detail.path);
      }
    } catch (cause) {
      if (!mounted.current) return;
      const raw = cause instanceof Error ? cause.message : String(cause);
      if (action === 'undo' && /not\s*found|enoent|no such/i.test(raw)) {
        setUndone(true);
        onUndone?.();
        return;
      }
      const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '');
      setError(cleaned);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
    }
  };
  return (
    <div
      data-skill-creation-receipt
      className="group flex min-w-0 items-center gap-2 text-xs text-text-500"
    >
      <span role="status" className="min-w-0 truncate">
        {undone ? (zh ? '✓ 已撤销：' : '✓ Undone: ') : zh ? '已自动沉淀技能 · ' : 'Skill saved · '}
        {skill.name}
      </span>
      {!undone && (
        <span className="flex shrink-0 items-center gap-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            disabled={pending !== null || (!onOpenPreview && !onOpenSkillPreview)}
            onClick={() => run('view')}
            className="shrink-0 rounded px-1 text-text-300 hover:bg-control-hover disabled:opacity-50"
          >
            {zh ? '查看' : 'View'}
          </button>
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => run('undo')}
            className="shrink-0 rounded px-1 text-text-300 hover:bg-control-hover disabled:opacity-50"
          >
            {zh ? '撤销' : 'Undo'}
          </button>
        </span>
      )}
      {error && (
        <span role="alert" className="min-w-0 truncate text-danger" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}
