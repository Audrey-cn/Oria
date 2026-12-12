import * as fs from 'node:fs';
import * as path from 'node:path';
import { TextDecoder } from 'node:util';
import { describeSkill, parseSkillFrontmatter } from '../../services/skillMetadata';
import { partitionSkillsBySecurity } from '../skill-security';

export interface SkillDefinition {
  name: string;
  description: string;
  body: string;
  filePath: string;
  /** Keywords that trigger this skill */
  triggers: string[];
}

/** A plugin root selected by the plugin registry after install/enable checks. */
export interface PluginSkillSource {
  pluginId: string;
  pluginName?: string;
  rootPath: string;
}

const SKILL_CACHE = new Map<string, SkillDefinition[]>();
const MAX_PLUGIN_MANIFEST_BYTES = 256 * 1024;
const MAX_PLUGIN_SKILL_BYTES = 256 * 1024;
const MAX_LOCAL_SKILL_BYTES = 256 * 1024;
const MAX_PLUGIN_SKILL_SOURCES = 128;
const MAX_SKILLS_PER_PLUGIN = 256;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
export const SKILL_DISABLED_MARKER = '.newcc-disabled';
const MANAGED_RUNTIME_ROOTS = new Set(['plugins', 'plugin-marketplaces', 'runtimes']);

export interface SkillScanOptions {
  /** Include independently installed skills that have been explicitly disabled. */
  includeDisabled?: boolean;
}

function isContainedPath(rootPath: string, targetPath: string): boolean {
  const relativePath = path.relative(rootPath, targetPath);
  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== '..' &&
      !path.isAbsolute(relativePath))
  );
}

function readContainedUtf8File(
  pluginRoot: string,
  filePath: string,
  maxBytes: number
): { content: string; filePath: string } | undefined {
  let fileDescriptor: number | undefined;
  try {
    const realRoot = fs.realpathSync(pluginRoot);
    const realFilePath = fs.realpathSync(filePath);
    if (!isContainedPath(realRoot, realFilePath)) return undefined;

    const noFollow = process.platform === 'win32' ? 0 : fs.constants.O_NOFOLLOW;
    fileDescriptor = fs.openSync(realFilePath, fs.constants.O_RDONLY | noFollow);
    const stat = fs.fstatSync(fileDescriptor);
    if (!stat.isFile() || stat.size > maxBytes) return undefined;

    // Read at most maxBytes + 1 so a file that grows between stat and read can
    // never force an unbounded allocation or slip past the byte cap.
    const bounded = Buffer.allocUnsafe(maxBytes + 1);
    let bytesRead = 0;
    while (bytesRead < bounded.byteLength) {
      const count = fs.readSync(
        fileDescriptor,
        bounded,
        bytesRead,
        bounded.byteLength - bytesRead,
        bytesRead
      );
      if (count === 0) break;
      bytesRead += count;
    }
    if (bytesRead > maxBytes) return undefined;

    const content = UTF8_DECODER.decode(bounded.subarray(0, bytesRead));
    if (content.includes('\0')) return undefined;
    return { content: content.replace(/^\uFEFF/, ''), filePath: realFilePath };
  } catch {
    return undefined;
  } finally {
    if (fileDescriptor !== undefined) {
      try {
        fs.closeSync(fileDescriptor);
      } catch {
        // The caller already treats an unreadable plugin file as unavailable.
      }
    }
  }
}

function parseSkillContent(content: string, filePath: string): SkillDefinition | undefined {
  const lines = content.split('\n');
  const frontmatter: Record<string, string> = {};
  let bodyStart = 0;

  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line === '---') {
        bodyStart = i + 1;
        break;
      }
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        frontmatter[key] = value;
      }
    }
  }

  const name = frontmatter.name || path.basename(filePath, '.md');
  const description = frontmatter.description || '';
  const explicitTriggers = (frontmatter.triggers || '')
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const inferredTriggers = name
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((part) => part.length >= 3);
  const triggers = Array.from(
    new Set([name.toLowerCase(), ...explicitTriggers, ...inferredTriggers])
  );
  const body = lines.slice(bodyStart).join('\n').trim();

  if (!body) return undefined;
  return { name, description, body, filePath, triggers };
}

/** Parse a SKILL.md file into a SkillDefinition */
function parseSkillFile(filePath: string): SkillDefinition | undefined {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_LOCAL_SKILL_BYTES) return undefined;
    const content = UTF8_DECODER.decode(fs.readFileSync(filePath));
    if (content.includes('\0')) return undefined;
    return parseSkillContent(content, filePath);
  } catch {
    return undefined;
  }
}

/**
 * Load only SKILL.md files reachable through a plugin's manifest-declared
 * `skills` directory. The registry decides which roots are enabled; this
 * filesystem boundary independently rejects path escapes and unsafe text files.
 *
 * Results are memoized per source list (same policy as `scanSkills`: mutable
 * plugin files are trusted until `clearSkillCache`, e.g. `skill:rescan` or a
 * marketplace install). Enabling/disabling plugins changes the source list and
 * therefore misses naturally.
 */
export function scanDeclaredPluginSkills(sources: readonly PluginSkillSource[]): SkillDefinition[] {
  const cacheKey = `plugin-skills:${sources
    .map((source) => `${source.pluginId}\u0000${source.rootPath}`)
    .join('\u0001')}`;
  const cached = SKILL_CACHE.get(cacheKey);
  if (cached) return cached;

  const skills = scanDeclaredPluginSkillsUncached(sources);
  SKILL_CACHE.set(cacheKey, skills);
  return skills;
}

function scanDeclaredPluginSkillsUncached(
  sources: readonly PluginSkillSource[]
): SkillDefinition[] {
  const skills: SkillDefinition[] = [];
  const seenFiles = new Set<string>();

  for (const source of sources.slice(0, MAX_PLUGIN_SKILL_SOURCES)) {
    try {
      const realRoot = fs.realpathSync(source.rootPath);
      if (!fs.statSync(realRoot).isDirectory()) continue;

      const manifestCandidates = [
        path.join(realRoot, '.codex-plugin', 'plugin.json'),
        path.join(realRoot, 'plugin.json'),
      ];
      const manifestPath = manifestCandidates.find((candidate) => fs.existsSync(candidate));
      if (!manifestPath) continue;
      const manifestFile = readContainedUtf8File(realRoot, manifestPath, MAX_PLUGIN_MANIFEST_BYTES);
      if (!manifestFile) continue;

      const manifest = JSON.parse(manifestFile.content) as Record<string, unknown>;
      const declaredPath = typeof manifest.skills === 'string' ? manifest.skills.trim() : '';
      if (!declaredPath || path.isAbsolute(declaredPath)) continue;

      const skillsRootCandidate = path.resolve(realRoot, declaredPath);
      if (!isContainedPath(realRoot, skillsRootCandidate)) continue;
      const realSkillsRoot = fs.realpathSync(skillsRootCandidate);
      if (
        !isContainedPath(realRoot, realSkillsRoot) ||
        !fs.statSync(realSkillsRoot).isDirectory()
      ) {
        continue;
      }

      const candidates = [path.join(realSkillsRoot, 'SKILL.md')];
      const entries = fs
        .readdirSync(realSkillsRoot, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules'
        )
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, MAX_SKILLS_PER_PLUGIN);
      for (const entry of entries) {
        candidates.push(path.join(realSkillsRoot, entry.name, 'SKILL.md'));
      }

      for (const candidate of candidates) {
        const file = readContainedUtf8File(realRoot, candidate, MAX_PLUGIN_SKILL_BYTES);
        if (!file || seenFiles.has(file.filePath)) continue;
        const skill = parseSkillContent(file.content, file.filePath);
        if (!skill) continue;
        seenFiles.add(file.filePath);
        skills.push(skill);
      }
    } catch {
      // A malformed or concurrently removed plugin must not break other skills.
    }
  }

  return skills;
}

/**
 * Scan a local learning root for independent SKILL.md files. Plugin/cache/runtime
 * roots at the first level are deliberately excluded: plugin skills enter only
 * through `scanDeclaredPluginSkills` after the parent plugin is enabled.
 */
export function scanSkills(rootDir: string, options: SkillScanOptions = {}): SkillDefinition[] {
  const cacheKey = `skills:${options.includeDisabled ? 'all' : 'enabled'}:${rootDir}`;
  const cached = SKILL_CACHE.get(cacheKey);
  if (cached) return cached;

  const skills: SkillDefinition[] = [];
  try {
    const walk = (dir: string, depth: number) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        if (depth === 0 && entry.isDirectory() && MANAGED_RUNTIME_ROOTS.has(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath, depth + 1);
        } else if (entry.name === 'SKILL.md') {
          if (
            !options.includeDisabled &&
            fs.existsSync(path.join(path.dirname(fullPath), SKILL_DISABLED_MARKER))
          ) {
            continue;
          }
          const skill = parseSkillFile(fullPath);
          if (skill) skills.push(skill);
        }
      }
    };
    walk(rootDir, 0);
  } catch {
    /* directory may not exist */
  }

  SKILL_CACHE.set(cacheKey, skills);
  return skills;
}

/**
 * Scan a Claude-compatible commands directory (`~/.claude/commands`) for `*.md`
 * slash-command files and normalize each into a SkillDefinition (C-5). Unlike
 * `scanSkills`, command files are plain `*.md` (not `SKILL.md`); name comes from
 * the filename (subdirectories namespace it as `dir/name`), description/tags via
 * shared metadata, and the command name is used as a trigger so it stays
 * matchable.
 */
export function scanClaudeCommands(commandsDir: string): SkillDefinition[] {
  const cacheKey = `claude-commands:${commandsDir}`;
  const cached = SKILL_CACHE.get(cacheKey);
  if (cached) return cached;

  const skills: SkillDefinition[] = [];
  const walk = (dir: string, ns: string[]) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, [...ns, entry.name]);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          const base = entry.name.replace(/\.md$/, '');
          const name = [...ns, base].join('/');
          const { description, tags } = describeSkill(name, content);
          const { body } = parseSkillFrontmatter(content);
          if (!body.trim()) continue;
          const triggers = Array.from(new Set([base.toLowerCase(), ...tags]));
          skills.push({ name, description, body: body.trim(), filePath: fullPath, triggers });
        } catch {
          /* skip unreadable files */
        }
      }
    }
  };
  walk(commandsDir, []);

  SKILL_CACHE.set(cacheKey, skills);
  return skills;
}

/**
 * All locally-available skills: installed SKILL.md skills under `rootDir` plus
 * Claude-compatible commands under `commandsDir`, de-duplicated by name (C-5).
 */
export function collectLocalSkills(
  rootDir: string,
  commandsDir: string,
  options: SkillScanOptions = {}
): SkillDefinition[] {
  const managedSkillsRoot = path.join(rootDir, 'skills');
  const skills = scanSkills(
    fs.existsSync(managedSkillsRoot) ? managedSkillsRoot : rootDir,
    options
  );
  const commands = scanClaudeCommands(commandsDir);
  const seen = new Set(skills.map((skill) => skill.name));
  return [...skills, ...commands.filter((command) => !seen.has(command.name))];
}

/** Local/command skills plus operational skills from enabled plugin roots. */
export function collectRuntimeSkills(
  rootDir: string,
  commandsDir: string,
  pluginSources: readonly PluginSkillSource[] = [],
  options: SkillScanOptions = {}
): SkillDefinition[] {
  const localSkills = collectLocalSkills(rootDir, commandsDir, options);
  const seen = new Set(localSkills.map((skill) => skill.name));
  const pluginSkills = scanDeclaredPluginSkills(pluginSources).filter((skill) => {
    if (seen.has(skill.name)) return false;
    seen.add(skill.name);
    return true;
  });
  return [...localSkills, ...pluginSkills];
}

/** Match skills to a user prompt based on trigger keywords */
export function matchSkills(skills: SkillDefinition[], prompt: string): SkillDefinition[] {
  const lower = prompt.toLowerCase();
  return skills.filter((skill) => {
    if (skill.triggers.length === 0) return false;
    return skill.triggers.some((trigger) => lower.includes(trigger));
  });
}

/**
 * Build the skill instruction text for injection into the system prompt. Skills are
 * security-scanned first: a skill whose body trips a `critical` rule (prompt
 * injection, destructive command, credential exfiltration, …) is WITHHELD from the
 * prompt — a malicious SKILL.md/command otherwise gets its body injected verbatim.
 */
export function buildSkillInstruction(skills: SkillDefinition[]): string {
  if (skills.length === 0) return '';
  const { allowed, blocked } = partitionSkillsBySecurity(skills);
  for (const { skill, report } of blocked) {
    const top = report.findings[0];
    console.warn(
      `[skill-security] withheld skill "${skill.name}" from injection: ${top?.title ?? 'critical finding'} (line ${top?.line}) — ${skill.filePath}`
    );
  }
  if (allowed.length === 0) return '';
  const lines = allowed.map((skill) => `## Skill: ${skill.name}\n${skill.body}`);
  return `\n\n---\n# Active Skills\n${lines.join('\n\n')}`;
}

/** Clear the skill cache (useful when skills change) */
export function clearSkillCache() {
  SKILL_CACHE.clear();
}
