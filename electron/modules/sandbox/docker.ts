import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

interface DockerRunOptions {
  image: string;
  command: string[];
  workDir?: string;
  timeoutMs?: number;
  memoryMb?: number;
  networkDisabled?: boolean;
}

interface DockerRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: string;
}

interface ExecFileFailure extends Error {
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  code?: number | string | null;
}

function outputToString(output: string | Buffer | undefined): string {
  if (output === undefined) return '';
  return typeof output === 'string' ? output : output.toString('utf-8');
}

async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync('docker', ['--version'], { timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function runInDocker(options: DockerRunOptions): Promise<DockerRunResult> {
  const args = ['run', '--rm'];

  if (options.memoryMb) {
    args.push('--memory', `${options.memoryMb}m`);
  }

  if (options.networkDisabled) {
    args.push('--network', 'none');
  }

  if (options.workDir) {
    args.push('--workdir', options.workDir);
  }

  args.push(options.image, ...options.command);

  try {
    const { stdout, stderr } = await execFileAsync('docker', args, {
      timeout: options.timeoutMs ?? 60000,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as ExecFileFailure;
    const exitCode = typeof err.code === 'number' ? err.code : null;
    return {
      ok: false,
      stdout: outputToString(err.stdout),
      stderr: outputToString(err.stderr),
      exitCode,
      error: err.message?.slice(0, 500),
    };
  }
}

export const dockerSandbox = {
  isDockerAvailable,
  runInDocker,
};

export type { DockerRunOptions, DockerRunResult };
