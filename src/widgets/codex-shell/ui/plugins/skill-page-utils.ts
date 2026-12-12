export interface SkillEntry {
  id: string;
  name: string;
  description?: string;
  filePath: string;
  enabled: boolean;
  tags: string[];
}

export interface SkillInstallRecordForMatch {
  slug: string;
  name: string;
  path: string;
}

export function normalizeSkillSlug(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function skillEntrySlug(skill: SkillEntry) {
  const idTail = skill.id.includes(':') ? skill.id.split(':').pop() : skill.id;
  return normalizeSkillSlug(idTail || skill.name);
}

export function findInstalledSkillRecord<TRecord extends SkillInstallRecordForMatch>(
  skill: SkillEntry,
  records: TRecord[]
): TRecord | undefined {
  const slug = skillEntrySlug(skill);
  return records.find((record) => {
    if (record.slug === slug) return true;
    if (normalizeSkillSlug(record.name) === slug) return true;
    return (
      skill.filePath.includes(`/${record.slug}/`) || skill.filePath.includes(`\\${record.slug}\\`)
    );
  });
}

/**
 * Plugin runtime entries are already rendered from parent-plugin metadata. Keep
 * an identically named standalone install visible so it never loses its own
 * lifecycle controls because of a name collision.
 */
export function shouldShowStandaloneSkill<TRecord extends SkillInstallRecordForMatch>(
  skill: SkillEntry,
  records: TRecord[],
  pluginSkillNames: ReadonlySet<string>
): boolean {
  return Boolean(findInstalledSkillRecord(skill, records)) || !pluginSkillNames.has(skill.name);
}
