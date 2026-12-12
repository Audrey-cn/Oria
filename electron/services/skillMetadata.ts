/**
 * skillMetadata — parse a skill/command markdown file's YAML-ish frontmatter and
 * derive a short description + tags. Original New CC implementation (frontmatter
 * is simple `key: value` lines, not full YAML).
 */

export interface ParsedSkill {
  frontmatter: Record<string, string>;
  body: string;
}

export interface SkillDescription {
  name: string;
  description: string;
  tags: string[];
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseSkillFrontmatter(content: string): ParsedSkill {
  const text = content ?? '';
  if (!text.startsWith('---')) {
    return { frontmatter: {}, body: text };
  }
  const match = FRONTMATTER_RE.exec(text);
  if (!match) {
    return { frontmatter: {}, body: text };
  }
  const [, block, body] = match;
  const frontmatter: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    frontmatter[key] = line.slice(idx + 1).trim();
  }
  return { frontmatter, body };
}

function firstMeaningfulLine(body: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // Strip leading markdown heading markers.
    return line.replace(/^#+\s*/, '').trim();
  }
  return '';
}

function firstHeading(body: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#')) return line.replace(/^#+\s*/, '').trim();
  }
  return '';
}

function addCsv(into: Set<string>, value?: string): void {
  if (!value) return;
  for (const part of value.split(',')) {
    const tag = part.trim().toLowerCase();
    if (tag) into.add(tag);
  }
}

export function describeSkill(path: string, content?: string): SkillDescription {
  const name = path || '';
  const { frontmatter, body } = parseSkillFrontmatter(content ?? '');

  let description = (frontmatter.description ?? '').trim();
  if (!description) description = firstMeaningfulLine(body);
  if (!description) description = name;

  const tags = new Set<string>();
  addCsv(tags, frontmatter.tags);
  addCsv(tags, frontmatter.triggers);
  const heading = firstHeading(body);
  if (heading) tags.add(heading.toLowerCase());

  return { name, description, tags: [...tags] };
}
