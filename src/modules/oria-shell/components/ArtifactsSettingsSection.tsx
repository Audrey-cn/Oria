import { useEffect, useMemo, useState } from 'react';
import { Code2, FileCode2, Image } from 'lucide-react';
import type { ArtifactKind, ArtifactRecord } from '../../chat-shell';
import { useAllArtifacts, useArtifactRecord } from '../../../stores/useArtifactRegistry';
import { ArtifactVersionPreview } from '../../../widgets/detail-panel';
import type { SettingsSectionLifecycle } from '../../../widgets/settings-shell';
import {
  canonicalOriaCorePublicProfile,
  preserveProfileSessionIdentity,
} from '../hooks/useOriaCoreChatAuthority';
import {
  ARTIFACT_FILTERS,
  artifactKindCounts,
  filterArtifacts,
  groupArtifactsBySession,
  type ArtifactFilter,
} from '../model/oriaCoreArtifacts';
import {
  listOriaCoreProfileScopes,
  readOriaCoreSessionPage,
} from '../model/oriaCoreProfileCatalog';
import { isOriaCoreSessionOpenable } from '../model/oriaCoreSessionOpenability';
import { readOriaCoreSidebarBootstrap } from '../model/oriaCoreSidebarBootstrapCache';
import type { OriaCoreSessionView } from '../model/types';

const copy = {
  en: {
    all: 'All',
    allSessions: 'All sessions',
    artifacts: 'artifacts',
    code: 'Code',
    emptyDesc: 'Generated code, HTML and SVG blocks from your chats appear here.',
    emptyTitle: 'No artifacts yet',
    html: 'HTML',
    noMatch: 'No artifacts match this filter.',
    openInWorkspace: 'Open in workspace',
    selectPrompt: 'Select an artifact to preview it here.',
    sessions: 'Sessions',
    svg: 'SVG',
    title: 'Artifacts',
    subtitle: 'Code, HTML and SVG generated across sessions',
    versions: (count: number) => `${count} version${count === 1 ? '' : 's'}`,
  },
  zh: {
    all: '全部',
    allSessions: '全部会话',
    artifacts: '个产物',
    code: '代码',
    emptyDesc: '对话中生成的代码、HTML 与 SVG 代码块会出现在这里。',
    emptyTitle: '暂无产物',
    html: 'HTML',
    noMatch: '没有匹配的产物。',
    openInWorkspace: '在工作区打开',
    selectPrompt: '选择一个产物，在这里预览。',
    sessions: '会话',
    svg: 'SVG',
    title: '产物',
    subtitle: '跨会话生成的代码、HTML 与 SVG',
    versions: (count: number) => `${count} 个版本`,
  },
} as const;

const FILTER_ICONS: Record<ArtifactKind, typeof Code2> = {
  code: Code2,
  html: FileCode2,
  svg: Image,
};

function sessionTitlesFrom(
  sessions: OriaCoreSessionView[],
  previous?: Readonly<Record<string, string>>
): Record<string, string> {
  const titles: Record<string, string> = Object.assign(Object.create(null), previous);
  for (const session of sessions) titles[session.sessionId] = session.title ?? '';
  return titles;
}

async function listArtifactSessions(
  oriaCore: ElectronAPI['oriaCore']
): Promise<OriaCoreSessionView[]> {
  const scopes = await listOriaCoreProfileScopes().catch(() => [null]);
  const profiles = [...new Set(scopes.map(canonicalOriaCorePublicProfile))];
  const list = async (archived: 'exclude' | 'only') => {
    const results = await Promise.allSettled(
      profiles.map((profile) => readOriaCoreSessionPage(oriaCore, archived, profile))
    );
    return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  };
  const [active, archived] = await Promise.all([list('exclude'), list('only')]);
  return preserveProfileSessionIdentity([...active.filter(isOriaCoreSessionOpenable), ...archived]);
}

interface ArtifactsSettingsSectionProps {
  language: 'en' | 'zh';
  /** 接收 lifecycle 以符合 Settings section 接口规范，此面板为只读不使用。 */
  lifecycle?: SettingsSectionLifecycle;
  onOpenArtifact?: (artifactId: string) => void;
}

export function ArtifactsSettingsSection({
  language,
  onOpenArtifact,
}: ArtifactsSettingsSectionProps) {
  const t = copy[language];
  const allArtifacts = useAllArtifacts();
  const hasArtifacts = allArtifacts.length > 0;
  const [filter, setFilter] = useState<ArtifactFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessionTitles, setSessionTitles] = useState(() =>
    sessionTitlesFrom(readOriaCoreSidebarBootstrap()?.sessions ?? [])
  );

  useEffect(() => {
    const oriaCore = window.electronAPI?.oriaCore;
    if (!hasArtifacts || typeof oriaCore?.listSessions !== 'function') return;
    let cancelled = false;
    void listArtifactSessions(oriaCore).then((sessions) => {
      if (!cancelled && sessions.length > 0) {
        setSessionTitles((previous) => sessionTitlesFrom(sessions, previous));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [hasArtifacts]);

  const counts = useMemo(() => artifactKindCounts(allArtifacts), [allArtifacts]);
  const filtered = useMemo(
    () => filterArtifacts(allArtifacts, filter, null),
    [allArtifacts, filter]
  );
  const groups = useMemo(
    () => groupArtifactsBySession(filtered, sessionTitles),
    [filtered, sessionTitles]
  );

  const selectedRecord = useArtifactRecord(selectedId);

  useEffect(() => {
    if (selectedId && !filtered.some((r) => r.id === selectedId)) {
      setSelectedId(null);
    }
  }, [filtered, selectedId]);

  const openInWorkspace = () => {
    if (selectedRecord && onOpenArtifact) onOpenArtifact(selectedRecord.id);
  };

  return (
    <section className="flex min-h-0 flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-text-100">{t.title}</h2>
        <p className="mt-1 text-xs text-text-400">{t.subtitle}</p>
      </div>

      <div className="flex items-center gap-1.5">
        {ARTIFACT_FILTERS.map((f) => {
          const Icon = f !== 'all' ? FILTER_ICONS[f as ArtifactKind] : null;
          return (
            <button
              key={f}
              type="button"
              data-artifact-filter={f}
              onClick={() => setFilter(f)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                filter === f
                  ? 'bg-control-active text-text-100 shadow-control'
                  : 'text-text-400 hover:bg-control-hover hover:text-text-200'
              }`}
            >
              {Icon ? <Icon size={12} /> : null}
              {(t[f === 'all' ? 'all' : (f as keyof typeof t)] as string) ?? f}
              {f !== 'all' && counts[f as ArtifactKind] > 0 ? (
                <span className="ml-1 text-[10px] text-text-400">{counts[f as ArtifactKind]}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {allArtifacts.length === 0 ? (
        <div
          data-artifacts-empty
          className="flex flex-col items-center justify-center gap-2 py-16 text-center"
        >
          <p className="text-sm font-medium text-text-300">{t.emptyTitle}</p>
          <p className="max-w-[260px] text-xs text-text-400">{t.emptyDesc}</p>
        </div>
      ) : filtered.length === 0 ? (
        <p data-artifacts-no-match className="py-12 text-center text-xs text-text-400">
          {t.noMatch}
        </p>
      ) : (
        <div className="flex min-h-0 gap-3" style={{ height: 420 }}>
          <div
            data-artifact-session-list
            className="w-56 shrink-0 overflow-y-auto rounded-lg border border-border-subtle bg-panel/40"
          >
            <div className="flex flex-col gap-3 px-3 py-3">
              {groups.map((group) => (
                <div key={group.sessionId} data-artifact-session={group.sessionId}>
                  <div className="mb-1 flex items-center justify-between text-[10px] text-text-400">
                    <span className="truncate pr-2">{group.label}</span>
                    <span>
                      {group.artifacts.length} {t.artifacts}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {group.artifacts.map((record: ArtifactRecord) => {
                      const Icon = FILTER_ICONS[record.kind];
                      const active = selectedId === record.id;
                      return (
                        <button
                          key={record.id}
                          type="button"
                          data-artifact-item={record.id}
                          onClick={() => setSelectedId(record.id)}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                            active
                              ? 'bg-control-active text-text-100 shadow-control'
                              : 'text-text-300 hover:bg-control-hover'
                          }`}
                        >
                          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-control text-text-400">
                            <Icon size={13} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium">
                              {record.title}
                            </span>
                            <span className="block text-[10px] text-text-400">
                              {t[record.kind]} · {t.versions(record.versions.length)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            data-artifact-preview-pane
            className="min-w-0 flex-1 overflow-hidden rounded-lg border border-border-subtle bg-panel/40"
          >
            {selectedRecord ? (
              <div className="flex h-full min-h-0 flex-col">
                {onOpenArtifact ? (
                  <div className="flex items-center justify-end border-b border-border-subtle px-3 py-1.5">
                    <button
                      type="button"
                      data-artifact-open-workspace
                      onClick={openInWorkspace}
                      className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
                    >
                      {t.openInWorkspace}
                    </button>
                  </div>
                ) : null}
                <div className="min-h-0 flex-1">
                  <ArtifactVersionPreview artifactId={selectedRecord.id} language={language} />
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center text-xs text-text-400">
                {t.selectPrompt}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
