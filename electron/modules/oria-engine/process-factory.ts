import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from 'node:child_process';

export interface OriaCoreProcessFactory {
  spawn(
    command: string,
    args: string[],
    options: SpawnOptionsWithoutStdio
  ): ChildProcessWithoutNullStreams;
}

export const nodeOriaCoreProcessFactory: OriaCoreProcessFactory = {
  spawn(command, args, options) {
    return spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  },
};
