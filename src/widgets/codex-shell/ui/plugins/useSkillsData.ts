import { useCallback, useEffect, useMemo, useState } from 'react';
import { tLang } from '../../../../shared/i18n';
import { useConfirmStore } from '../../../../shared/ui/GlobalConfirmDialog';
import {
  findInstalledSkillRecord,
  shouldShowStandaloneSkill,
  type SkillEntry,
} from './skill-page-utils';
import {
  matchesQuery,
  skillsPageCopy,
  type InstalledSkillRecord,
  type SkillMarketplaceItem,
} from './skill-card-utils';

const SKILLS_PAGE_SIZE = 24;

interface PluginSkillItem {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  pluginName: string;
  pluginEnabled: boolean;
  pluginSource: string;
}

export interface UseSkillsDataOptions {
  pluginSkillItems: PluginSkillItem[];
  language: string;
}

export function confirmSkillRemoval(
  skillName: string,
  copy: ReturnType<typeof skillsPageCopy>,
  confirm: (message: string) => boolean | Promise<boolean>
): boolean | Promise<boolean> {
  return confirm(copy.confirmRemoveSkill(skillName));
}

export function useSkillsData({ pluginSkillItems, language }: UseSkillsDataOptions) {
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [installedRecords, setInstalledRecords] = useState<InstalledSkillRecord[]>([]);
  const [marketplaceSkills, setMarketplaceSkills] = useState<SkillMarketplaceItem[]>([]);
  const [marketplaceTotal, setMarketplaceTotal] = useState(0);
  const [error, setError] = useState('');
  const [marketplaceError, setMarketplaceError] = useState('');
  const [query, setQuery] = useState('');
  const [activeSkillTab, setActiveSkillTab] = useState<'installed' | 'marketplace'>('installed');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [updatingSlug, setUpdatingSlug] = useState<string | null>(null);
  const copy = useMemo(() => skillsPageCopy(language), [language]);

  const loadSkills = useCallback(
    async ({ rescan = false }: { rescan?: boolean } = {}) => {
      const api = window.electronAPI?.skill;
      if (!api?.list) {
        setSkills([]);
        setInstalledRecords([]);
        setError('');
        return;
      }
      try {
        setError('');
        if (rescan && api.rescan) await api.rescan();
        const result = await api.list();
        setSkills(Array.isArray(result) ? result : []);
        if (api.listInstalledRecords) {
          const records = await api.listInstalledRecords();
          setInstalledRecords(Array.isArray(records) ? records : []);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : copy.failedLoadSkills);
        setSkills([]);
        setInstalledRecords([]);
      }
    },
    [copy.failedLoadSkills]
  );

  const loadMarketplace = useCallback(async () => {
    const api = window.electronAPI?.skill;
    if (!api?.listMarketplace) {
      setMarketplaceSkills([]);
      setMarketplaceTotal(0);
      setMarketplaceError('');
      return;
    }
    try {
      setMarketplaceError('');
      const result = await api.listMarketplace({
        page: 1,
        pageSize: SKILLS_PAGE_SIZE,
        keyword: query.trim() || undefined,
        sortBy: 'score',
        order: 'desc',
      });
      setMarketplaceSkills(Array.isArray(result.skills) ? result.skills : []);
      setMarketplaceTotal(result.total ?? result.skills.length);
    } catch (err: unknown) {
      setMarketplaceError(err instanceof Error ? err.message : copy.failedLoadSkillHub);
      setMarketplaceSkills([]);
      setMarketplaceTotal(0);
    }
  }, [copy.failedLoadSkillHub, query]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await loadSkills({ rescan: true });
      if (activeSkillTab === 'marketplace') await loadMarketplace();
    } finally {
      setIsRefreshing(false);
    }
  }, [activeSkillTab, loadMarketplace, loadSkills]);

  const handleInstallMarketplaceSkill = useCallback(
    async (skill: SkillMarketplaceItem) => {
      const api = window.electronAPI?.skill;
      if (!api?.installFromMarketplace) {
        setMarketplaceError(copy.skillHubDesktopOnly);
        return;
      }
      setInstallingSlug(skill.slug);
      try {
        setMarketplaceError('');
        const result = await api.installFromMarketplace({
          slug: skill.slug,
          version: skill.version,
          scope: 'global',
        });
        if (!result?.ok) {
          throw new Error(copy.failedInstall(skill.name));
        }
        await loadSkills({ rescan: true });
        await loadMarketplace();
      } catch (err: unknown) {
        setMarketplaceError(err instanceof Error ? err.message : copy.failedInstall(skill.name));
      } finally {
        setInstallingSlug(null);
      }
    },
    [copy, loadMarketplace, loadSkills]
  );

  const handleInstallLocalPath = useCallback(
    async (path: string) => {
      const api = window.electronAPI?.skill;
      if (!api?.installFromLocalPath) {
        setError(copy.localInstallDesktopOnly);
        return;
      }
      try {
        setError('');
        const result = await api.installFromLocalPath({ path, scope: 'global' });
        if (!result?.ok) {
          throw new Error(copy.failedInstallLocalSkill);
        }
        await loadSkills({ rescan: true });
        setActiveSkillTab('installed');
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : copy.failedInstallLocalSkill);
      }
    },
    [copy, loadSkills]
  );

  const handleSelectLocalPackage = useCallback(async () => {
    const api = window.electronAPI?.skill;
    if (!api?.selectLocalPackage) {
      setError(copy.localInstallDesktopOnly);
      return;
    }
    try {
      setError('');
      const selectedPath = await api.selectLocalPackage();
      if (selectedPath) await handleInstallLocalPath(selectedPath);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : copy.failedSelectLocalSkill);
    }
  }, [copy, handleInstallLocalPath]);

  const handleUninstallSkill = useCallback(
    async (skillId: string, skillName: string) => {
      const api = window.electronAPI?.skill;
      if (!api?.uninstall) return;
      if (
        !(await confirmSkillRemoval(skillName, copy, (message) =>
          useConfirmStore.getState().showConfirm({
            message,
            confirmLabel: tLang(language, 'common.delete'),
            cancelLabel: tLang(language, 'common.cancel'),
            danger: false,
          })
        ))
      )
        return;
      try {
        setError('');
        await api.uninstall(skillId);
        await loadSkills({ rescan: true });
        if (activeSkillTab === 'marketplace') await loadMarketplace();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : copy.failedRemoveSkill);
      }
    },
    [activeSkillTab, copy, language, loadMarketplace, loadSkills]
  );

  const handleSetSkillEnabled = useCallback(
    async (skillId: string, enabled: boolean) => {
      const api = window.electronAPI?.skill;
      if (!api?.setEnabled) {
        setError(copy.localInstallDesktopOnly);
        return;
      }
      try {
        setError('');
        await api.setEnabled(skillId, enabled);
        await loadSkills({ rescan: true });
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : copy.failedToggleSkill);
      }
    },
    [copy, loadSkills]
  );

  const updateSkill = useCallback(
    async (skillId: string, surface: 'installed' | 'marketplace') => {
      const api = window.electronAPI?.skill;
      if (!api?.update) {
        const message = copy.localInstallDesktopOnly;
        if (surface === 'marketplace') setMarketplaceError(message);
        else setError(message);
        return;
      }
      setUpdatingSlug(skillId);
      try {
        if (surface === 'marketplace') setMarketplaceError('');
        else setError('');
        const result = await api.update(skillId);
        if (!result?.ok) throw new Error(copy.failedUpdateSkill);
        await loadSkills({ rescan: true });
        if (surface === 'marketplace' || activeSkillTab === 'marketplace') {
          await loadMarketplace();
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : copy.failedUpdateSkill;
        if (surface === 'marketplace') setMarketplaceError(message);
        else setError(message);
      } finally {
        setUpdatingSlug(null);
      }
    },
    [activeSkillTab, copy, loadMarketplace, loadSkills]
  );

  const handleUpdateInstalledSkill = useCallback(
    (skillId: string) => updateSkill(skillId, 'installed'),
    [updateSkill]
  );

  const handleUpdateMarketplaceSkill = useCallback(
    (skill: SkillMarketplaceItem) => updateSkill(skill.slug, 'marketplace'),
    [updateSkill]
  );

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  useEffect(() => {
    if (activeSkillTab !== 'marketplace') return undefined;
    const timer = window.setTimeout(() => void loadMarketplace(), 220);
    return () => window.clearTimeout(timer);
  }, [activeSkillTab, loadMarketplace]);

  const filteredSkills = useMemo(() => {
    const pluginSkillNames = new Set(pluginSkillItems.map((item) => item.name));
    return skills.filter(
      (skill) =>
        shouldShowStandaloneSkill(skill, installedRecords, pluginSkillNames) &&
        matchesQuery([skill.name, skill.id, skill.filePath, skill.tags.join(' ')], query)
    );
  }, [installedRecords, query, skills, pluginSkillItems]);

  const filteredPluginSkills = useMemo(
    () =>
      pluginSkillItems.filter((item) =>
        matchesQuery([item.name, item.pluginName, item.description], query)
      ),
    [pluginSkillItems, query]
  );

  const hasQuery = query.trim().length > 0;

  const pluginSkillNames = new Set(pluginSkillItems.map((item) => item.name));
  const standaloneSkillKeys = skills
    .filter((skill) => shouldShowStandaloneSkill(skill, installedRecords, pluginSkillNames))
    .map((skill) => `standalone:${skill.id}`);
  const allInstalledCount = new Set([
    ...standaloneSkillKeys,
    ...pluginSkillItems.map((skill) => `plugin:${skill.id}`),
  ]).size;

  return {
    skills,
    installedRecords,
    marketplaceSkills,
    marketplaceTotal,
    error,
    marketplaceError,
    query,
    setQuery,
    activeSkillTab,
    setActiveSkillTab,
    isRefreshing,
    installingSlug,
    updatingSlug,
    copy,
    handleRefresh,
    handleInstallMarketplaceSkill,
    handleSelectLocalPackage,
    handleUninstallSkill,
    handleSetSkillEnabled,
    handleUpdateInstalledSkill,
    handleUpdateMarketplaceSkill,
    filteredSkills,
    filteredPluginSkills,
    allInstalledCount,
    hasQuery,
    findInstalledSkillRecord,
  };
}
