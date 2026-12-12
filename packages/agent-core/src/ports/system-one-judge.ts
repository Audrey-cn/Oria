/**
 * system-one-judge — JEV-inspired "System One" non-generative fast judgment port.
 *
 * Separates high-frequency, bounded semantic decisions (routing, guardrails,
 * interruption gating, trajectory scoring) from slow, free-text generative
 * LLMs ("System Two"). Any future Oria feature needing a binary check, multi-way
 * classification, or calibrated score should depend on `SystemOneJudgePort`
 * rather than prompting a frontier LLM to emit fragile JSON.
 *
 * Three typed primitives:
 *   - `noul`:   binary yes/no judgment with calibrated probability [0, 1]
 *   - `choice`: single selection from bounded discrete options with probabilities
 *   - `score`:  ordered rating on a discrete scale (default 1..5)
 */

export interface NoulJudgment {
  answer: boolean;
  probability: number;
  confidence: number;
  latencyMs: number;
  provider: string;
}

export interface ChoiceJudgment<T extends string = string> {
  selected: T;
  probabilities: Record<T, number>;
  confidence: number;
  latencyMs: number;
  provider: string;
}

export interface ScoreJudgment {
  score: number;
  min: number;
  max: number;
  normalized: number;
  confidence: number;
  latencyMs: number;
  provider: string;
}

export interface SystemOneJudgeRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SystemOneJudgePort {
  readonly providerName: string;

  noul(
    state: string,
    question: string,
    options?: SystemOneJudgeRequestOptions
  ): Promise<NoulJudgment>;

  choice<T extends string>(
    state: string,
    question: string,
    choices: readonly [T, ...T[]],
    options?: SystemOneJudgeRequestOptions
  ): Promise<ChoiceJudgment<T>>;

  score(
    state: string,
    rubric: string,
    scale?: { min?: number; max?: number },
    options?: SystemOneJudgeRequestOptions
  ): Promise<ScoreJudgment>;
}

/**
 * Deterministic, zero-network fallback implementation of `SystemOneJudgePort`
 * using lexical overlap scoring. Guarantees every System-1 call site works
 * offline and in unit tests until a live JEV / fast-classifier adapter is bound.
 */
export class HeuristicSystemOneJudge implements SystemOneJudgePort {
  readonly providerName = 'heuristic-local';

  private tokenize(text: string): Set<string> {
    const matches = text.toLowerCase().match(/[a-z0-9_-]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
    return new Set(matches);
  }

  private overlapRatio(a: Set<string>, b: Set<string>): number {
    if (b.size === 0) return 0;
    let hits = 0;
    for (const token of b) {
      if (a.has(token)) hits += 1;
    }
    return hits / b.size;
  }

  noul(state: string, question: string): Promise<NoulJudgment> {
    const t0 = Date.now();
    const stateTokens = this.tokenize(state);
    const qTokens = this.tokenize(question);
    const ratio = this.overlapRatio(stateTokens, qTokens);
    const probability = Math.min(0.95, Math.max(0.05, Number((0.15 + ratio * 0.8).toFixed(3))));
    const answer = probability >= 0.5;
    return Promise.resolve({
      answer,
      probability,
      confidence: Number(Math.abs(probability - 0.5) * 2),
      latencyMs: Date.now() - t0,
      provider: this.providerName,
    });
  }

  choice<T extends string>(
    state: string,
    question: string,
    choices: readonly [T, ...T[]]
  ): Promise<ChoiceJudgment<T>> {
    const t0 = Date.now();
    const contextTokens = this.tokenize(`${state} ${question}`);
    const rawScores = choices.map((c) => 0.1 + this.overlapRatio(contextTokens, this.tokenize(c)));
    const total = rawScores.reduce((acc, v) => acc + v, 0);

    const probabilities = {} as Record<T, number>;
    let bestIdx = 0;
    for (let i = 0; i < choices.length; i += 1) {
      const prob = Number((rawScores[i] / total).toFixed(4));
      probabilities[choices[i]] = prob;
      if (rawScores[i] > rawScores[bestIdx]) bestIdx = i;
    }

    const selected = choices[bestIdx];
    return Promise.resolve({
      selected,
      probabilities,
      confidence: probabilities[selected],
      latencyMs: Date.now() - t0,
      provider: this.providerName,
    });
  }

  score(
    state: string,
    rubric: string,
    scale?: { min?: number; max?: number }
  ): Promise<ScoreJudgment> {
    const t0 = Date.now();
    const min = Math.floor(scale?.min ?? 1);
    const max = Math.max(min + 1, Math.floor(scale?.max ?? 5));
    const ratio = this.overlapRatio(this.tokenize(state), this.tokenize(rubric));
    const normalized = Math.min(1, Math.max(0, ratio));
    const score = Math.round(min + normalized * (max - min));
    return Promise.resolve({
      score,
      min,
      max,
      normalized: Number(normalized.toFixed(3)),
      confidence: Number((0.4 + normalized * 0.5).toFixed(3)),
      latencyMs: Date.now() - t0,
      provider: this.providerName,
    });
  }
}
