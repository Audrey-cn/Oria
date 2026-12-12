import type { VaultInjectionRecord } from '../../types/electron-api-features';
import type { StarmapEdge } from './starmapLayout';

export type Note = {
  id: string;
  title: string;
  category: string;
  body: string;
  updated_at?: string;
  updatedAt?: string | number;
  [key: string]: unknown;
};

export type NoteCategory = 'preference' | 'project' | 'artifact' | 'conversation' | 'workflow';

export const categories = [
  { id: 'preference', zh: '偏好', en: 'Preference' },
  { id: 'project', zh: '项目', en: 'Project' },
  { id: 'artifact', zh: '产物', en: 'Artifact' },
  { id: 'conversation', zh: '对话', en: 'Conversation' },
  { id: 'workflow', zh: '工作流', en: 'Workflow' },
] as const;

export const categoryOf = (note: Note): NoteCategory =>
  categories.find(({ id, zh }) => id === note.category || zh === note.category)?.id ??
  (note.category === 'decision' ? 'project' : 'conversation');

export const categoryName = (note: Note, zh: boolean) =>
  categories.find(({ id }) => id === categoryOf(note))![zh ? 'zh' : 'en'];

export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

export const wikiPattern = () => /\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/g;

export const linksOf = (note: Note) =>
  Array.from(
    new Set([
      ...strings(note.links),
      ...(Array.isArray(note.links)
        ? []
        : Array.from(note.body.matchAll(wikiPattern()), (match) => match[1])),
    ])
  );

export function readListing(value: unknown) {
  const listing = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const rows = Array.isArray(value) ? value : (listing.notes ?? listing.items ?? listing.memories);
  const notes: Note[] = Array.isArray(rows)
    ? rows
        .filter((item) => item && typeof item === 'object')
        .map((item, i) => ({
          ...item,
          id: String(item.id ?? i),
          title: String(item.title ?? item.text ?? item.id ?? ''),
          body: String(item.body ?? item.content ?? item.text ?? ''),
          category: String(item.category ?? item.kind ?? 'conversation'),
        }))
    : [];
  const injections =
    listing.injections && typeof listing.injections === 'object'
      ? (listing.injections as Record<string, VaultInjectionRecord>)
      : {};
  const edges = Array.isArray(listing.edges) ? (listing.edges as StarmapEdge[]) : undefined;
  return { notes, injections, edges };
}

export function noteTime(note: Note): number {
  return safeDate(note.updatedAt ?? note.updated_at)?.getTime() ?? 0;
}

/** Returns a Date only when the value is a real, representable timestamp. */
export function safeDate(value: number | string | Date | null | undefined): Date | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const ts =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ts) || Math.abs(ts) > 8.64e15) return undefined;
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function formatTime(value: number | string | undefined, zh: boolean): string {
  if (!value) return '';
  const date = safeDate(value);
  return date
    ? new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(date)
    : '';
}

export function makeNoteResolver(notes: Note[]) {
  const ids = new Map(notes.map((note) => [note.id, note]));
  const paths = new Map<string, Note>();
  const names = new Map<string, Note | null>();
  const normalize = (name: string) =>
    name.trim().replace(/\.md$/i, '').normalize('NFC').toLowerCase();
  for (const note of notes) {
    const path = typeof note.relativePath === 'string' ? normalize(note.relativePath) : '';
    if (path) paths.set(path, note);
    const aliases = new Set([normalize(note.title), path.split('/').at(-1)]);
    for (const alias of aliases) if (alias) names.set(alias, names.has(alias) ? null : note);
  }
  return (link: string) => {
    const target = link.split('#', 1)[0].trim();
    return (
      ids.get(target) ?? paths.get(normalize(target)) ?? names.get(normalize(target)) ?? undefined
    );
  };
}

export function connectedIds(edges: StarmapEdge[], id: string, hops: number) {
  const ids = new Set(id ? [id] : []);
  for (let step = 0; step < hops; step++) {
    const next = new Set(ids);
    for (const { source, target } of edges) {
      if (ids.has(source)) next.add(target);
      if (ids.has(target)) next.add(source);
    }
    next.forEach((neighbor) => ids.add(neighbor));
  }
  return ids;
}
