import type { ParsedCommand, RiskClassification } from './types';

function classification(
  risk: RiskClassification['risk'],
  ruleId: string,
  reason: string
): RiskClassification {
  return { risk, ruleId, reason, recoverable: true };
}

function hasExecutable(command: ParsedCommand, names: readonly string[]): boolean {
  return command.executables.some((executable) => names.includes(executable.name));
}

function firstPackageAction(name: string, argv: readonly string[]): string | undefined {
  const optionsWithValues: Readonly<Record<string, ReadonlySet<string>>> = {
    apt: new Set(['-o', '--option', '-c', '--config-file']),
    'apt-get': new Set(['-o', '--option', '-c', '--config-file']),
    dnf: new Set(['--config', '-c', '--setopt', '--installroot', '--releasever']),
    gem: new Set(['--config-file']),
    npm: new Set(['--prefix', '--cache', '--userconfig', '--workspace', '-w', '--registry']),
    pnpm: new Set(['--dir', '-C', '--workspace-dir', '--store-dir', '--registry']),
    yarn: new Set(['--cwd', '--cache-folder', '--modules-folder', '--registry']),
    pip: new Set([
      '--python',
      '--proxy',
      '--timeout',
      '--retries',
      '--cache-dir',
      '--cert',
      '--client-cert',
      '--index-url',
      '--extra-index-url',
    ]),
    pip3: new Set([
      '--python',
      '--proxy',
      '--timeout',
      '--retries',
      '--cache-dir',
      '--cert',
      '--client-cert',
      '--index-url',
      '--extra-index-url',
    ]),
  };
  const valueOptions = optionsWithValues[name] ?? new Set<string>();
  const args = argv.slice(1);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--') return args[index + 1]?.toLowerCase();
    if (valueOptions.has(argument)) {
      index += 1;
      continue;
    }
    if (
      argument.startsWith('-') ||
      [...valueOptions].some((option) => argument.startsWith(`${option}=`))
    ) {
      continue;
    }
    return argument.toLowerCase();
  }
  return undefined;
}

function changesPackages(command: ParsedCommand): boolean {
  const packageManagers = new Set([
    'apt',
    'apt-get',
    'brew',
    'dnf',
    'yum',
    'pacman',
    'npm',
    'pnpm',
    'yarn',
    'pip',
    'pip3',
    'gem',
  ]);
  const mutationActions = new Set(['install', 'add', 'remove', 'uninstall', 'upgrade', 'update']);
  return command.executables.some(
    (executable) =>
      packageManagers.has(executable.name) &&
      mutationActions.has(firstPackageAction(executable.name, executable.argv) ?? '')
  );
}

function changesServiceState(command: ParsedCommand): boolean {
  const mutationActions = new Set([
    'bootstrap',
    'bootout',
    'load',
    'unload',
    'enable',
    'disable',
    'kickstart',
    'start',
    'stop',
    'restart',
    'reload',
    'daemon-reload',
    'create',
    'delete',
    'config',
  ]);
  return command.executables.some((executable) => {
    if (!['launchctl', 'systemctl', 'service', 'sc'].includes(executable.name)) return false;
    return executable.argv.slice(1).some((argument) => mutationActions.has(argument.toLowerCase()));
  });
}

function downloadsIntoInterpreter(command: ParsedCommand): boolean {
  for (let index = 0; index < command.segments.length - 1; index += 1) {
    if (command.segments[index + 1].operator !== '|') continue;
    const leftName = command.executables.find(
      (executable) => executable.segmentIndex === index
    )?.name;
    const rightName = command.executables.find(
      (executable) => executable.segmentIndex === index + 1
    )?.name;
    if (
      leftName &&
      rightName &&
      ['curl', 'wget', 'fetch'].includes(leftName) &&
      ['sh', 'bash', 'zsh', 'dash', 'python', 'python3', 'perl', 'ruby', 'node'].includes(rightName)
    ) {
      return true;
    }
  }
  return false;
}

export function classifyRecoverableRisk(command: ParsedCommand): RiskClassification {
  if (downloadsIntoInterpreter(command)) {
    return classification(
      'dangerous',
      'risk.downloaded-execution',
      'Downloaded content is executed by an interpreter.'
    );
  }
  if (
    command.executables.some(
      (executable) =>
        executable.name === 'git' &&
        executable.argv.slice(1).some((argument) => ['reset', 'clean'].includes(argument)) &&
        executable.argv
          .slice(1)
          .some((argument) => argument === '--hard' || /^-[a-z]*f[a-z]*$/i.test(argument))
    )
  ) {
    return classification(
      'dangerous',
      'risk.destructive-version-control',
      'Version-control state or untracked work may be discarded.'
    );
  }
  if (hasExecutable(command, ['rm', 'rmdir', 'del', 'erase', 'truncate', 'shred'])) {
    return classification(
      'dangerous',
      'risk.destructive-file-operation',
      'Command deletes or truncates scoped data.'
    );
  }
  if (changesPackages(command)) {
    return classification(
      'dangerous',
      'risk.package-install',
      'Command installs or changes software packages.'
    );
  }
  if (changesServiceState(command)) {
    return classification(
      'dangerous',
      'risk.service-management',
      'Command changes host service state.'
    );
  }
  if (hasExecutable(command, ['chmod', 'chown', 'chgrp', 'icacls', 'takeown'])) {
    return classification(
      'cautious',
      'risk.permissions',
      'Command changes filesystem permissions or ownership.'
    );
  }
  if (command.redirects.some((redirect) => redirect.operator.startsWith('>'))) {
    return classification(
      'cautious',
      'risk.file-write',
      'Command writes through shell redirection.'
    );
  }
  if (hasExecutable(command, ['curl', 'wget', 'scp', 'sftp', 'ssh', 'nc', 'ncat', 'netcat'])) {
    return classification(
      'cautious',
      'risk.network-access',
      'Command accesses an external network or host.'
    );
  }
  return classification('safe', 'risk.safe', 'No recoverable risk rule matched.');
}
