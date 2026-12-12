export interface StructuredCommandInput {
  command: string;
  args?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Normalize every public run_commands input shape into one owned representation. */
export function normalizeCommandInput(input: unknown): StructuredCommandInput[] {
  const visit = (value: unknown): StructuredCommandInput[] => {
    if (typeof value === 'string') return value.trim() ? [{ command: value }] : [];
    if (Array.isArray(value)) return value.flatMap(visit);
    if (!isRecord(value)) return [];
    if ('commands' in value) return visit(value.commands);
    if ('input' in value) return visit(value.input);
    const command = value.command ?? value.cmd;
    if (typeof command !== 'string' || !command.trim()) return [];
    const args = Array.isArray(value.args)
      ? value.args.filter((arg): arg is string => typeof arg === 'string')
      : undefined;
    return [{ command, args }];
  };

  return visit(input);
}

/** Render a structured entry for policy inspection without invoking a shell. */
export function renderCommandForValidation(input: StructuredCommandInput): string {
  return [input.command, ...(input.args ?? [])].join(' ');
}

function shellQuote(value: string): string {
  if (process.platform === 'win32') return `"${value.replace(/"/g, '\\"')}"`;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/** Render exactly the command line handed to CommandExecutorService. */
export function renderCommandForExecution(input: StructuredCommandInput): string {
  if (!input.args) return input.command;
  return [shellQuote(input.command), ...input.args.map(shellQuote)].join(' ');
}
