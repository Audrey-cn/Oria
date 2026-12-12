import { assertVaultReceiptCurrent, vaultMaskedHint } from '../../../electron/shared/secret-vault';
import type {
  SecretVaultApi,
  SecretVaultEntrySummary,
  SecretVaultTarget,
} from '../../types/secret-vault';

/** Browser previews retain receipt metadata only. Never persist user input to browser storage. */
export function createVaultMock(): SecretVaultApi {
  let entries: SecretVaultEntrySummary[] = [];
  let lastUpdateMs = 0;
  const timestamp = () => {
    lastUpdateMs = Math.max(Date.now(), lastUpdateMs + 1);
    return new Date(lastUpdateMs).toISOString();
  };
  const priority = { session: 0, project: 1, global: 2 };
  const matches = (entry: SecretVaultEntrySummary, target: SecretVaultTarget) =>
    entry.envVar === target.envVar &&
    (!target.scope || target.scope === entry.scope) &&
    (entry.scope !== 'project' || target.projectPath === entry.projectPath);
  const select = (target: SecretVaultTarget) =>
    entries
      .filter((entry) => matches(entry, target))
      .sort((a, b) => priority[a.scope] - priority[b.scope])[0];
  return {
    async lookupSecret(target) {
      const summary = select(target);
      return {
        found: !!summary,
        summary: summary ? structuredClone(summary) : null,
        alreadyAuthorized:
          !!summary &&
          (summary.autoTrustAllBots || summary.trustedBots.includes(target.profile ?? 'default')),
      };
    },
    async storeSecret(input) {
      if (
        !/^[A-Z][A-Z0-9_]{0,127}$/.test(input.envVar) ||
        !input.value ||
        (input.scope === 'project' && !input.projectPath) ||
        (input.autoTrustAllBots && input.scope !== 'global')
      )
        throw new Error('Invalid vault request.');
      const summary: SecretVaultEntrySummary = {
        envVar: input.envVar,
        scope: input.scope,
        projectPath: input.scope === 'project' ? input.projectPath : null,
        maskedHint: vaultMaskedHint(input.value),
        trustedBots: input.autoTrustAllBots
          ? [input.profile ?? 'default', '*']
          : [input.profile ?? 'default'],
        autoTrustAllBots: !!input.autoTrustAllBots,
        updatedAt: timestamp(),
      };
      entries = [...entries.filter((entry) => !matches(entry, summary)), summary];
      return structuredClone(summary);
    },
    async authorizeBot(input) {
      const summary = select(input);
      if (!summary) throw new Error('Vault secret not found.');
      assertVaultReceiptCurrent(summary, input);
      if (input.autoTrustAllBots && summary.scope !== 'global')
        throw new Error('Automatic bot trust requires global scope.');
      const trusted = new Set(summary.trustedBots);
      trusted.add(input.profile ?? 'default');
      if (input.autoTrustAllBots === true) trusted.add('*');
      if (input.autoTrustAllBots === false) trusted.delete('*');
      if (
        trusted.size === summary.trustedBots.length &&
        summary.trustedBots.every((bot) => trusted.has(bot))
      )
        return structuredClone(summary);
      summary.trustedBots = [...trusted];
      summary.autoTrustAllBots = trusted.has('*');
      summary.updatedAt = timestamp();
      return structuredClone(summary);
    },
    async revokeSecret(target) {
      const selected = (entry: SecretVaultEntrySummary) =>
        !target.scope && target.projectPath === undefined
          ? entry.envVar === target.envVar
          : matches(entry, target);
      for (const entry of entries.filter(selected)) assertVaultReceiptCurrent(entry, target);
      entries = entries.filter((entry) => !selected(entry));
    },
    async listSecrets() {
      return structuredClone(entries);
    },
  };
}
