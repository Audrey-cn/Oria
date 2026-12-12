/**
 * ReviewService port — the code-review boundary.
 *
 * The core defines what a review is (ReviewRequest → ReviewResult); the concrete
 * reviewer (which actually calls a model over a git diff) is an Electron-side
 * adapter wired at the composition root. This lets the agent invoke review as a
 * bounded capability without the loop knowing about providers, git, or prompts.
 */

import type { ReviewRequest, ReviewResult } from '../contracts/review';

export interface ReviewRunOptions {
  signal?: AbortSignal;
  /** Override the reviewer model id. */
  modelId?: string;
}

export interface ReviewService {
  review(request: ReviewRequest, options?: ReviewRunOptions): Promise<ReviewResult>;
}
