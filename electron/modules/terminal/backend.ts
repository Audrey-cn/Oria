export interface TerminalBackendDisposable {
  dispose(): void;
}

export interface TerminalBackendExitEvent {
  exitCode: number;
  signal?: number;
}

export interface TerminalBackendSpawnOptions {
  shell: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  name: string;
}

export interface TerminalBackendProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): TerminalBackendDisposable;
  onExit(listener: (event: TerminalBackendExitEvent) => void): TerminalBackendDisposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface TerminalBackend {
  spawn(options: TerminalBackendSpawnOptions): TerminalBackendProcess;
}
