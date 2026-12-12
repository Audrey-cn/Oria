import type { Logger, LogMeta } from '@oria/agent-core';
import { redactSecrets, redactSecretsDeep } from '@oria/agent-core';
import { loggerService } from '../../modules/logger';

/**
 * Logger adapter — bridges the core's Logger port to New CC's loggerService so
 * native-kernel runs are observable in the dev log under the `agent-core` module.
 *
 * Every message and meta object is scrubbed of credentials before it is written,
 * so an incidental key/token in a prompt or tool result never lands in the log.
 */
export class ModuleLogger implements Logger {
  private readonly log = loggerService.createModuleLogger('agent-core');

  private scrub(meta?: LogMeta): LogMeta | undefined {
    return meta === undefined ? undefined : (redactSecretsDeep(meta) as LogMeta);
  }

  debug(message: string, meta?: LogMeta): void {
    this.log.debug(redactSecrets(message), this.scrub(meta));
  }
  info(message: string, meta?: LogMeta): void {
    this.log.info(redactSecrets(message), this.scrub(meta));
  }
  warn(message: string, meta?: LogMeta): void {
    this.log.warn(redactSecrets(message), this.scrub(meta));
  }
  error(message: string, meta?: LogMeta): void {
    this.log.error(redactSecrets(message), this.scrub(meta));
  }
}
