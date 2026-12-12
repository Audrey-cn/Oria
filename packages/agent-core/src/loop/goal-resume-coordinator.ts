/**
 * GoalResumeCoordinator — decides whether to auto-continue a run across turns.
 *
 * Enhanced version: supports evaluation-based resumption where a lightweight
 * model judges whether the goal condition is met. When an evaluator is used,
 * natural stops (the agent finished) can still trigger resumption if the
 * evaluator says the goal isn't met yet.
 *
 * Without an evaluator, behavior is unchanged: only non-natural stops
 * (step cap, tool storm) trigger resumption.
 */

import type { StopReason } from '../contracts/events';
import type { GoalEvaluation } from './goal-evaluator';

export interface GoalResumeOptions {
  /** Hard cap on auto-resumes per run. */
  maxResumes?: number;
  /** Consecutive no-progress resumes that abandon the goal. */
  noProgressLimit?: number;
}

export interface TurnOutcome {
  stopReason: StopReason;
  /** Whether the turn produced any assistant output / tool progress. */
  producedOutput: boolean;
  /** Optional evaluator judgment — when present, overrides the default logic. */
  evaluation?: GoalEvaluation;
}

export interface ResumeDecision {
  resume: boolean;
  reason: string;
  /** How many resumes have been issued (including this one when resume=true). */
  attempt: number;
  /** Evaluator feedback to inject into the next turn (when available). */
  feedback?: string;
}

const DEFAULT_MAX_RESUMES = 5;
const DEFAULT_NO_PROGRESS_LIMIT = 2;

export class GoalResumeCoordinator {
  private resumes = 0;
  private noProgressStreak = 0;
  private readonly maxResumes: number;
  private readonly noProgressLimit: number;

  constructor(options: GoalResumeOptions = {}) {
    this.maxResumes = Math.max(0, options.maxResumes ?? DEFAULT_MAX_RESUMES);
    this.noProgressLimit = Math.max(1, options.noProgressLimit ?? DEFAULT_NO_PROGRESS_LIMIT);
  }

  evaluate(outcome: TurnOutcome): ResumeDecision {
    // --- Evaluation-based path ---
    // If the evaluator provided a judgment, use it regardless of stop reason.
    // This allows resuming after natural stops when the goal isn't met.
    if (outcome.evaluation) {
      const evaluationStatus = outcome.evaluation.status;
      if (evaluationStatus === 'unknown') {
        return {
          resume: false,
          reason: `goal evaluation unknown: ${outcome.evaluation.reason}`,
          attempt: this.resumes,
        };
      }
      if (evaluationStatus === 'met') {
        return {
          resume: false,
          reason: `goal achieved: ${outcome.evaluation.reason}`,
          attempt: this.resumes,
        };
      }

      // Goal not met — check resume budget
      if (this.resumes >= this.maxResumes) {
        return {
          resume: false,
          reason: `resume cap reached (${this.maxResumes})`,
          attempt: this.resumes,
        };
      }

      // Check no-progress: if the evaluator keeps saying the same thing
      // without the agent making progress, stop.
      if (outcome.producedOutput) {
        this.noProgressStreak = 0;
      } else {
        this.noProgressStreak += 1;
        if (this.noProgressStreak >= this.noProgressLimit) {
          return { resume: false, reason: 'no progress across resumes', attempt: this.resumes };
        }
      }

      this.resumes += 1;
      return {
        resume: true,
        reason: `goal not met: ${outcome.evaluation.reason}`,
        attempt: this.resumes,
        feedback: outcome.evaluation.nextStep,
      };
    }

    // --- Legacy path (no evaluator) ---
    // Natural conclusions are never auto-resumed.
    if (
      outcome.stopReason === 'stop' ||
      outcome.stopReason === 'aborted' ||
      outcome.stopReason === 'error'
    ) {
      return {
        resume: false,
        reason: `natural stop (${outcome.stopReason})`,
        attempt: this.resumes,
      };
    }

    if (this.resumes >= this.maxResumes) {
      return {
        resume: false,
        reason: `resume cap reached (${this.maxResumes})`,
        attempt: this.resumes,
      };
    }

    if (outcome.producedOutput) {
      this.noProgressStreak = 0;
    } else {
      this.noProgressStreak += 1;
      if (this.noProgressStreak >= this.noProgressLimit) {
        return { resume: false, reason: 'no progress across resumes', attempt: this.resumes };
      }
    }

    this.resumes += 1;
    return {
      resume: true,
      reason: `continuing after ${outcome.stopReason}`,
      attempt: this.resumes,
    };
  }
}
