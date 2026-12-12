import type { OriaCoreServerRequest } from './json-rpc-client';
import type { OriaCoreGatewayEvent } from './protocol';
import type { OriaCorePromptResponse } from './service-types';

interface PromptStep {
  id: string;
  payload: Record<string, unknown>;
  questionId?: string;
}

interface PendingPrompt {
  request: OriaCoreServerRequest;
  sessionId: string;
  kind: OriaCorePromptResponse['kind'];
  step: PromptStep;
  remaining: PromptStep[];
  submitting: boolean;
}

export class OriaCoreDesktopPrompts {
  private readonly pending = new Map<string, PendingPrompt>();

  constructor(
    private readonly emit: (sessionId: string, event: OriaCoreGatewayEvent) => void,
    private readonly lock: (
      sessionId: string,
      requestId: string,
      questionId: string,
      answer: string | null
    ) => Promise<{ status: string; remaining?: string[] }>,
    private readonly checkVaultGrant?: (sessionId: string, envVar: string) => void
  ) {}

  accept(sessionId: string, request: OriaCoreServerRequest): boolean {
    const { method, params } = request;
    if (method !== 'sudo' && method !== 'secret' && method !== 'clarify') return false;
    if (this.pending.has(request.id)) return true;

    const steps: PromptStep[] = [];
    if (method === 'clarify') {
      if (!Array.isArray(params.questions) || params.questions.length > 5) return false;
      const seen = new Set<string>();
      for (const question of params.questions) {
        if (
          !question ||
          typeof question.qid !== 'string' ||
          typeof question.question !== 'string' ||
          !question.qid ||
          seen.has(question.qid)
        )
          return false;
        seen.add(question.qid);
        const locked =
          params.answers &&
          typeof params.answers === 'object' &&
          Object.hasOwn(params.answers, question.qid)
            ? (params.answers as Record<string, unknown>)[question.qid]
            : undefined;
        if (typeof locked === 'string' || locked === null) {
          continue;
        }
        steps.push({
          id: `${request.id}:${steps.length}`,
          questionId: question.qid,
          payload: {
            question: question.question,
            choices: question.choices,
            multi_select: question.multi_select === true,
          },
        });
      }
    } else {
      steps.push({
        id: request.id,
        payload:
          method === 'sudo'
            ? { command: typeof params.command === 'string' ? params.command : '' }
            : {
                prompt: params.prompt,
                env_var: params.env_var,
                ...(this.checkVaultGrant
                  ? {
                      vaultSupported:
                        !!params.metadata &&
                        typeof params.metadata === 'object' &&
                        'oria_vault' in params.metadata &&
                        params.metadata.oria_vault === true,
                    }
                  : {}),
              },
      });
    }
    const [step, ...remaining] = steps;
    if (!step) return false;
    const prompt: PendingPrompt = {
      request,
      sessionId,
      kind: method,
      step,
      remaining,
      submitting: false,
    };
    this.pending.set(request.id, prompt);
    this.publish(prompt);
    return true;
  }

  async respond(input: OriaCorePromptResponse): Promise<void> {
    const id = input.requestId.split(':', 1)[0];
    const prompt = this.pending.get(id);
    if (
      !prompt ||
      prompt.kind !== input.kind ||
      prompt.sessionId !== input.sessionId ||
      prompt.step.id !== input.requestId ||
      prompt.submitting
    ) {
      throw new Error('Oria Core prompt is no longer available in this session');
    }
    if (input.kind === 'clarify') {
      const questionId = prompt.step.questionId;
      if (!questionId) throw new Error('Oria Core prompt has no question id');
      prompt.submitting = true;
      try {
        const receipt = await this.lock(
          input.sessionId,
          id,
          questionId,
          input.answer.trim() ? input.answer : null
        );
        if (this.pending.get(id) !== prompt) return;
        if (receipt.status === 'ok' && Array.isArray(receipt.remaining)) {
          const [next, ...remaining] = prompt.remaining.filter(
            (step) => step.questionId && receipt.remaining!.includes(step.questionId)
          );
          if (next) {
            prompt.step = next;
            prompt.remaining = remaining;
            this.publish(prompt);
            return;
          }
        } else if (receipt.status !== 'expired') {
          throw new Error('Oria Core returned an invalid clarification receipt');
        }
        this.withdraw(id, input.sessionId);
      } finally {
        prompt.submitting = false;
      }
      return;
    }

    let response: Record<string, unknown>;
    if ('vaultEnvVar' in input) {
      // Resolve only the env var requested by this exact, still-open runtime prompt.
      if (
        prompt.step.payload.env_var !== input.vaultEnvVar ||
        !this.checkVaultGrant ||
        prompt.step.payload.vaultSupported !== true
      ) {
        throw new Error('This runtime cannot receive the selected vault grant.');
      }
      this.checkVaultGrant(input.sessionId, input.vaultEnvVar);
      response = { vaultEnvVar: input.vaultEnvVar };
    } else {
      response = { value: (input.kind === 'sudo' ? input.password : input.value) ?? '' };
    }
    const sent = prompt.request.respond(response);
    this.withdraw(id, input.sessionId);
    if (!sent) throw new Error('Oria Core prompt connection is closed');
  }

  withdraw(id: string, sessionId: string): void {
    const prompt = this.pending.get(id);
    if (prompt?.sessionId !== sessionId) return;
    this.pending.delete(id);
    this.emit(sessionId, {
      type: 'host.prompt.withdrawn',
      session_id: sessionId,
      payload: { request_id: prompt.step.id },
    });
  }

  clear(sessionId?: string): void {
    for (const [id, prompt] of this.pending) {
      if (sessionId === undefined || prompt.sessionId === sessionId) {
        this.withdraw(id, prompt.sessionId);
      }
    }
  }

  private publish(prompt: PendingPrompt): void {
    this.emit(prompt.sessionId, {
      type: `${prompt.kind}.request`,
      session_id: prompt.sessionId,
      payload: { ...prompt.step.payload, request_id: prompt.step.id },
    });
  }
}
