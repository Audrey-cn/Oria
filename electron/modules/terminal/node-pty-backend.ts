import * as nodePty from 'node-pty';
import type {
  TerminalBackend,
  TerminalBackendProcess,
  TerminalBackendSpawnOptions,
} from './backend';

export class NodePtyBackend implements TerminalBackend {
  spawn(options: TerminalBackendSpawnOptions): TerminalBackendProcess {
    return nodePty.spawn(options.shell, options.args, {
      name: options.name,
      cwd: options.cwd,
      env: options.env,
      cols: options.cols,
      rows: options.rows,
    });
  }
}

export const nodePtyBackend = new NodePtyBackend();
