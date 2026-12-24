import { hasExplicitRpeScope, naturalIntent } from '../../shared/rpe-natural-intent';
import { createHash } from 'node:crypto';

// Opt in only from the submitted desktop message, before hints or tool results.
// Unknown or incomplete scoped commands can never expand into a write proposal.
const name = String.raw`[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,119}\.json`;
const command = new RegExp(String.raw`^\[RPE\] (pretty|minify) (${name}) (${name})$`, 'u');

export function proposalScope(text: string): string | null {
  const request = text.trim();
  const intent = naturalIntent(request);
  if (intent?.kind === 'clarify') return 'preview';
  if (intent?.kind === 'read')
    return 'read-' + createHash('sha256').update(intent.source).digest('hex');
  if (intent?.kind === 'copy') {
    const fields = [request, intent.source, intent.target, intent.style];
    return 'copy-' + createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  }
  if (!hasExplicitRpeScope(request)) return null;
  const parts = command.exec(request);
  if (!parts || parts[2].toLowerCase() === parts[3].toLowerCase()) return 'preview';
  return createHash('sha256').update(request, 'utf8').digest('hex');
}

export type TrustedRpeJsonPlan = Readonly<
  | { kind: 'read'; scope: string; parameters: Readonly<{ input_path: string }> }
  | {
      kind: 'copy';
      scope: string;
      parameters: Readonly<{
        task: string;
        input_path: string;
        output_path: string;
        style: 'pretty' | 'minify';
      }>;
    }
>;

export function recoveryPlan(text: string): TrustedRpeJsonPlan | null {
  const intent = naturalIntent(text.trim());
  const scope = proposalScope(text);
  if (!scope || !intent || intent.kind === 'clarify') return null;
  return intent.kind === 'read'
    ? { kind: 'read', scope, parameters: { input_path: intent.source } }
    : {
        kind: 'copy',
        scope,
        parameters: {
          task: text.trim(),
          input_path: intent.source,
          output_path: intent.target,
          style: intent.style,
        },
      };
}
