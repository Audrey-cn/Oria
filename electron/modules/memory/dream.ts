import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type {
  DreamConsolidationResult,
  DreamRunStatus,
  DreamSpark,
} from '../../../src/types/electron-api-features';
import {
  dreamTerms,
  isRepeatedIdea,
  meaningful,
  normalizeTerm,
  prepareDreamPair,
} from './dream-quality';
import { bindDreamModel, generateDreamPair, type DreamGenerationOptions } from './dream-pair';
import { readDreamRun, recordDreamRun } from './dream-run';
import type { DreamRunContext } from './dream-scheduler';
import { refreshDreamRsiProposals } from '../rsi/dream-evolve';
import { getConfiguredRsiReviewEffects } from '../rsi/ipc';
import { loggerService } from '../logger/service';
import {
  addVaultNoteLinks,
  compactNoteText,
  loadVaultEntries,
  makeGraph,
  noteSummary,
  readVaultSidecar,
  withVault,
  writeAtomic,
  writeVaultIndex,
  type VaultNote,
} from './vault';

export { parseDreamSparkResponse } from './dream-pair';
export type {
  DreamConsolidationResult,
  DreamSpark,
} from '../../../src/types/electron-api-features';

const SPARKS_FILENAME = '_sparks.json';
const sparkSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  insight: z.string(),
  linkedNodeIds: z.array(z.string()),
  actionPrompt: z.string(),
  confidence: z.number().min(0).max(1),
  createdAt: z.string().refine((date) => Number.isFinite(Date.parse(date))),
  dismissed: z.boolean(),
  mode: z.enum(['light-model', 'research-brief']).optional(),
  qualityVersion: z.literal(1).optional(),
});

async function readSparks(directory: string, reportUnreadable = false): Promise<DreamSpark[]> {
  const raw = await readVaultSidecar(path.join(directory, SPARKS_FILENAME));
  if (raw === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (reportUnreadable) throw new Error('Could not read the stored inspirations.');
    console.warn('[memory] Ignoring invalid JSON in _sparks.json');
    return [];
  }
  if (!Array.isArray(parsed)) {
    if (reportUnreadable) throw new Error('Could not read the stored inspirations.');
    console.warn('[memory] Expected an array in _sparks.json');
    return [];
  }
  const sparks = parsed.flatMap((item) => {
    const spark = sparkSchema.safeParse(item);
    return spark.success ? [spark.data] : [];
  });
  if (reportUnreadable && parsed.length && !sparks.length)
    throw new Error('Could not read the stored inspirations.');
  return sparks;
}

function writeSparks(directory: string, sparks: DreamSpark[], signal?: AbortSignal) {
  return writeAtomic(
    path.join(directory, SPARKS_FILENAME),
    JSON.stringify(sparks, null, 2) + '\n',
    signal ? async () => signal.throwIfAborted() : undefined
  );
}

function termsFor(note: VaultNote): Map<string, number> {
  const terms = new Map<string, number>();
  for (const [text, weight] of [
    [noteSummary(note.body.replace(/\[\[[^\]\n]+\]\]/g, ' '), Infinity), 1],
    [note.title, 2],
  ] as const) {
    for (const term of dreamTerms(text)) terms.set(term, weight);
  }
  for (const tag of note.tags) {
    const term = normalizeTerm(tag);
    if (meaningful(term)) terms.set(term, 3);
  }
  return terms;
}

interface Connection {
  left: VaultNote;
  right: VaultNote;
  topics: string[];
  strength: number;
}

function gatherConnections(notes: VaultNote[]): Connection[] {
  const postings = new Map<string, Array<{ index: number; weight: number }>>();
  const connections: Connection[] = [];
  for (const [index, note] of notes.entries()) {
    const matches = new Map<number, Array<{ term: string; weight: number }>>();
    for (const [term, weight] of termsFor(note)) {
      const previous = postings.get(term) ?? [];
      for (const match of previous) {
        const shared = matches.get(match.index) ?? [];
        shared.push({ term, weight: Math.min(weight, match.weight) });
        matches.set(match.index, shared);
      }
      previous.push({ index, weight });
      postings.set(term, previous);
    }
    for (const [otherIndex, shared] of matches) {
      if (shared.length < 2) continue;
      shared.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
      connections.push({
        left: notes[otherIndex],
        right: note,
        topics: shared.map(({ term }) => term),
        strength: shared.reduce((total, { weight }) => total + weight, 0),
      });
    }
  }
  return connections;
}

function sparkId({ left, right }: Connection): string {
  const pair = [left.id, right.id].sort();
  return 'spark-' + createHash('sha256').update(JSON.stringify(pair)).digest('hex').slice(0, 32);
}

function describeNote(note: VaultNote) {
  return {
    title: compactNoteText(note.title, 72),
    category: note.category,
    summary: noteSummary(note.body, 320),
  };
}

function settledSpark(spark: DreamSpark) {
  return spark.dismissed || (spark.qualityVersion === 1 && !!spark.mode);
}

function selectDreamPairs(connections: Connection[], history: DreamSpark[], cursor?: string) {
  const known = new Set(history.filter(settledSpark).map(({ id }) => id));
  const ranked = connections
    .filter(({ left, right }) => left.category !== right.category)
    .map((connection) => ({ id: sparkId(connection), connection }))
    .filter(({ id }) => !known.has(id))
    .sort((a, b) => b.connection.strength - a.connection.strength || a.id.localeCompare(b.id));
  // Give other pairs a chance after a model abstention or a rejected proposal.
  // Keep deterministic strength ordering and the two-pair budget.
  const start = cursor ? ranked.findIndex((pair) => pair.id === cursor) + 1 : 0;
  const candidates = [];
  const excerpts = new Map<string, ReturnType<typeof describeNote>>();
  function describe(note: VaultNote) {
    const excerpt = excerpts.get(note.id) ?? describeNote(note);
    excerpts.set(note.id, excerpt);
    return excerpt;
  }
  for (let offset = 0; offset < ranked.length; offset++) {
    const { id, connection } = ranked[(start + offset) % ranked.length];
    const notes = prepareDreamPair(describe(connection.left), describe(connection.right));
    if (!notes) continue;
    candidates.push({ id, connection, notes });
    if (candidates.length === 2) break;
  }
  return candidates;
}

export async function createDreamGeneration(
  context: DreamRunContext
): Promise<DreamGenerationOptions> {
  const { resolveOriaCoreProvider } = await import('../cli-agent-bot/oria-core-provider');
  const core = await resolveOriaCoreProvider();
  let config;
  const coreModelId = context.lightModelId?.trim() || core?.modelId;
  if (core?.baseUrl && coreModelId) {
    config = {
      providerId: core.apiMode === 'anthropic_messages' ? 'anthropic' : core.providerId,
      modelId: coreModelId,
      apiKey: core.apiKey,
      baseUrl: core.baseUrl,
    };
  } else {
    const { modelSettingsService } = await import('../model-settings');
    const settings = await modelSettingsService.get();
    config = await modelSettingsService.getRuntimeConfig(
      settings.modelProvider,
      context.lightModelId?.trim() || settings.modelName
    );
    if (!config.apiKey && config.providerId !== 'ollama' && config.providerId !== 'lm-studio') {
      throw new Error('Configure a supported model in Settings before running Dream.');
    }
  }
  const { providerRegistryService } = await import('../provider-registry');
  const provider = await providerRegistryService.createFromConfig(config);
  return bindDreamModel(context, provider, config.modelId);
}

type Candidate = ReturnType<typeof selectDreamPairs>[number];

// Check again before sending a delayed request and before publication. The model never
// holds the vault lock. A rejected or deleted note must not be sent again for correction.
async function checkSources(
  directory: string,
  { id, connection, notes }: Candidate,
  pending?: { title: string; insight: string; actionPrompt: string },
  signal?: AbortSignal
) {
  signal?.throwIfAborted();
  // Match discovery reads for a first attempt. Once there is a draft, unreadable
  // history must block both further billing for it and any replacement on disk.
  const previous = await readSparks(directory, pending !== undefined);
  const settled = previous.filter(settledSpark);
  if (settled.some((spark) => spark.id === id) || (pending && isRepeatedIdea(pending, settled)))
    return { outcome: 'duplicate' as const };
  const current = new Map(
    (await loadVaultEntries(directory, signal)).map(({ note }) => [note.id, note])
  );
  const linkedNodeIds = [connection.left.id, connection.right.id];
  for (const [i, noteId] of linkedNodeIds.entries()) {
    const note = current.get(noteId);
    if (!note) return { outcome: 'changed' as const };
    const excerpt = describeNote(note);
    if (
      excerpt.title !== notes[i].title ||
      excerpt.category !== notes[i].category ||
      excerpt.summary !== notes[i].summary
    )
      return { outcome: 'changed' as const };
  }
  return { previous, linkedNodeIds };
}

export async function runDreamConsolidation(
  vaultPath: string,
  language: 'zh' | 'en' = 'en',
  signal?: AbortSignal,
  generation?: DreamGenerationOptions
): Promise<DreamConsolidationResult> {
  signal?.throwIfAborted();
  const { result, index, candidates } = await withVault(vaultPath, async (directory) => {
    signal?.throwIfAborted();
    const ranAt = new Date().toISOString();
    // Orient and gather from one vault snapshot.
    const entries = await loadVaultEntries(directory, signal);
    signal?.throwIfAborted();
    const notes = entries.map(({ note }) => note);
    const connections = gatherConnections(notes);
    const previousSparks = await readSparks(directory);
    signal?.throwIfAborted();
    const { edges } = makeGraph(notes);
    const existingLinks = new Set(edges.map(({ source, target }) => `${source}:${target}`));
    const missingLinks = new Map<string, string[]>();
    for (const { left, right } of connections) {
      for (const [source, target] of [
        [left.id, right.id],
        [right.id, left.id],
      ]) {
        if (existingLinks.has(`${source}:${target}`)) continue;
        const links = missingLinks.get(source) ?? [];
        links.push(target);
        missingLinks.set(source, links);
      }
    }

    // Consolidate relationships in frontmatter, then index the live notes.
    let newLinksAdded = 0;
    for (const entry of entries) {
      const links = missingLinks.get(entry.note.id);
      if (!links) continue;
      signal?.throwIfAborted();
      await addVaultNoteLinks(directory, entry, links, signal);
      newLinksAdded += links.length;
    }
    signal?.throwIfAborted();
    const index = await writeVaultIndex(directory, notes, signal);

    const candidates = generation
      ? selectDreamPairs(connections, previousSparks, (await readDreamRun(directory))?.cursor)
      : [];
    const result: DreamConsolidationResult = {
      ok: true,
      scannedNotes: notes.length,
      newLinksAdded,
      indexTokenEstimate: index.tokenEstimate,
      sparksGenerated: 0,
      sparks: [],
      ranAt,
    };
    return { result, index, candidates };
  });
  await refreshDreamRsiProposals(vaultPath, index, signal, getConfiguredRsiReviewEffects()).catch(
    (error: unknown) => {
      signal?.throwIfAborted();
      loggerService.log('warn', 'Could not refresh Dream evolution proposals', 'rsi', {
        stage: 'proposal-refresh',
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  );
  if (!generation) return result;
  let proposals = 0;
  let calls = 0;
  let repairs = 0;
  let recoveries = 0;
  async function finish(
    outcome: DreamRunStatus['outcome'],
    sparks: DreamSpark[] = []
  ): Promise<DreamConsolidationResult> {
    signal?.throwIfAborted();
    const runStatus = {
      ranAt: result.ranAt,
      scannedNotes: result.scannedNotes,
      candidatePairs: candidates.length,
      proposals,
      calls,
      repairs,
      recoveries,
      outcome,
    };
    const rotate = outcome === 'model-empty' || outcome === 'filtered' || outcome === 'duplicate';
    await recordDreamRun(vaultPath, runStatus, rotate ? candidates.at(-1)?.id : undefined);
    const generationError =
      outcome === 'model-call' ||
      outcome === 'invalid-response' ||
      outcome === 'truncated' ||
      outcome === 'reasoning-only' ||
      outcome === 'blocked'
        ? outcome
        : undefined;
    return {
      ...result,
      runStatus,
      ...(generationError ? { generationError } : {}),
      sparksGenerated: sparks.length,
      sparks,
    };
  }
  if (!candidates.length) return finish('no-pairs');

  // Only pay for the next pair if there is still no publishable idea. No previous
  // pair's text, verdict or conversation is carried over to the next request.
  // A later abstention cannot erase an earlier rejection or incomplete model reply.
  const outcomes = [
    'model-empty',
    'duplicate',
    'filtered',
    'changed',
    'invalid-response',
    'truncated',
    'reasoning-only',
  ] as const;
  let outcome: (typeof outcomes)[number] = 'model-empty';
  function noteOutcome(next: (typeof outcomes)[number]) {
    if (outcomes.indexOf(next) > outcomes.indexOf(outcome)) outcome = next;
  }
  for (const candidate of candidates) {
    const attempt = await generateDreamPair(
      candidate,
      language,
      generation,
      signal,
      async (draft) => {
        const check = await withVault(vaultPath, (directory) =>
          checkSources(directory, candidate, draft, signal)
        );
        return check.outcome;
      }
    );
    calls += attempt.calls;
    if (attempt.retry === 'repair') repairs++;
    if (attempt.retry === 'recover') recoveries++;
    proposals += attempt.proposals;
    if (attempt.outcome === 'model-call' || attempt.outcome === 'blocked')
      return finish(attempt.outcome);
    if (attempt.outcome !== 'qualified') {
      noteOutcome(attempt.outcome);
      continue;
    }

    const { content } = attempt;
    const { id, connection } = candidate;
    const saved = await withVault(vaultPath, async (directory) => {
      const current = await checkSources(directory, candidate, content, signal);
      if (current.outcome) return current.outcome;
      // Deliberately omit evidence from both the saved spark and the run summary.
      const spark: DreamSpark = {
        id,
        title: content.title,
        insight: content.insight,
        actionPrompt: content.actionPrompt,
        qualityVersion: 1,
        mode: generation.mode,
        linkedNodeIds: current.linkedNodeIds,
        confidence: Math.min(0.96, (80 + connection.strength) / 100),
        createdAt: result.ranAt,
        dismissed: false,
      };
      await writeSparks(
        directory,
        [...current.previous.filter((prior) => prior.id !== id), spark],
        signal
      );
      return spark;
    });
    if (typeof saved !== 'string') return finish('generated', [saved]);
    noteOutcome(saved);
  }
  return finish(outcome);
}

async function visibleSparks(directory: string, reportUnreadable?: boolean) {
  return (await readSparks(directory, reportUnreadable))
    .filter(({ dismissed, mode }) => !dismissed && mode !== undefined)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
}

export async function listDreamSparks(
  vaultPath: string,
  options: { reportUnreadable?: boolean } = {}
): Promise<DreamSpark[]> {
  return withVault(vaultPath, (directory) => visibleSparks(directory, options.reportUnreadable));
}

export async function getDreamSnapshot(vaultPath: string) {
  return withVault(vaultPath, async (directory) => {
    const [sparks, stored] = await Promise.all([
      visibleSparks(directory, true),
      readDreamRun(directory),
    ]);
    if (!stored) return { sparks };
    const { cursor: _cursor, ...lastRun } = stored;
    return { sparks, lastRun };
  });
}

export async function dismissDreamSpark(
  vaultPath: string,
  sparkId: string
): Promise<{ ok: boolean }> {
  return withVault(vaultPath, async (directory) => {
    const sparks = await readSparks(directory);
    const spark = sparks.find(({ id }) => id === sparkId);
    if (!spark) return { ok: false };
    if (!spark.dismissed) {
      spark.dismissed = true;
      await writeSparks(directory, sparks);
    }
    return { ok: true };
  });
}
