import type { CommandParseResult, ParsedCommand, PermissionDecision } from './types';

const ROOT_OR_PROTECTED_PATH =
  /^(?:\/(?:System|Library|Applications|usr|etc|var|bin|sbin)(?:\/|$)|\/(?:\*.*)?$|~\/?$|\$\{?HOME\}?\/?$|[A-Za-z]:[\\/]?$|[A-Za-z]:[\\/](?:Windows|Program Files|ProgramData)(?:[\\/]|$))$/i;
const RAW_DEVICE_PATH =
  /^(?:\/dev\/(?:r?disk\d+|sd[a-z]\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|mapper\/[^/]+)|\\\\\.\\PhysicalDrive\d+)$/i;
const SENSITIVE_SOURCE =
  /(?:^|[\s'"=@])(?:\/etc\/(?:shadow|master\.passwd)|~?\/?.ssh\/(?:id_(?:rsa|dsa|ecdsa|ed25519)|config)|~?\/?.aws\/credentials|~?\/?.config\/(?:gcloud|gh)\/|\.env(?:\b|$)|login\.keychain|keychains\/)/i;
const EXTERNAL_URL = /^(?:https?|ftp):\/\/[^\s]+$/i;
const REMOTE_PATH = /^(?:[^@\s:]+@)?[^\s:]+:.+$/;

function decision(ruleId: string, reason: string): PermissionDecision {
  return {
    decision: 'deny',
    ruleId,
    risk: 'hardline',
    reason,
    decisionSource: 'hardline',
    recoverable: false,
  };
}

function noMatch(): PermissionDecision {
  return {
    decision: 'allow',
    ruleId: 'hardline.none',
    risk: 'safe',
    reason: 'No deterministic catastrophic command pattern matched.',
    decisionSource: 'hardline',
    recoverable: true,
  };
}

function isRecursiveRm(command: ParsedCommand): boolean {
  return command.executables.some((executable) => {
    if (executable.name !== 'rm') return false;
    const args = executable.argv.slice(1);
    const recursive = args.some(
      (argument) =>
        argument === '--recursive' ||
        (/^-[^-]+$/.test(argument) && argument.slice(1).toLowerCase().includes('r'))
    );
    if (!recursive) return false;
    const directTarget = args.some((argument) =>
      ROOT_OR_PROTECTED_PATH.test(argument.replace(/\/+$/, '') || '/')
    );
    if (directTarget) return true;
    const segmentSource = command.segments[executable.segmentIndex]?.source ?? '';
    const braceTarget = /(?:^|\s)\/\{([^{}\s'"`]+)\}(?=\s|$)/.exec(segmentSource);
    if (!braceTarget) return false;
    return braceTarget[1]
      .split(',')
      .some((entry) => ROOT_OR_PROTECTED_PATH.test(`/${entry.replace(/^\/+|\/+$/g, '')}`));
  });
}

function formatsFilesystem(command: ParsedCommand): boolean {
  return command.executables.some((executable) => {
    const args = executable.argv.slice(1);
    if (
      args.some((argument) =>
        ['--help', '--version', '--dry-run', '-h', '-n', '/?'].includes(argument)
      )
    ) {
      return false;
    }
    if (/^(?:mkfs(?:\..+)?|newfs(?:_.+)?|mke2fs)$/.test(executable.name)) {
      return args.some((argument) => RAW_DEVICE_PATH.test(argument));
    }
    if (executable.name === 'diskutil') {
      return (
        args.some((argument) => /^erase(?:disk|volume)$/i.test(argument)) &&
        args.some((argument) => RAW_DEVICE_PATH.test(argument) || /^disk\d+$/i.test(argument))
      );
    }
    if (executable.name === 'format') {
      return args.some((argument) => /^[A-Za-z]:$/.test(argument));
    }
    return false;
  });
}

function writesRawDevice(command: ParsedCommand): boolean {
  if (
    command.redirects.some(
      (redirect) => redirect.operator.startsWith('>') && RAW_DEVICE_PATH.test(redirect.target)
    )
  ) {
    return true;
  }
  return command.executables.some(
    (executable) =>
      executable.name === 'dd' &&
      executable.argv
        .slice(1)
        .some((argument) => argument.startsWith('of=') && RAW_DEVICE_PATH.test(argument.slice(3)))
  );
}

function isForkBomb(command: ParsedCommand): boolean {
  const compact = command.source.replace(/\s+/g, '');
  if (
    command.executables.some((executable) => executable.name === ':') &&
    /(?:^|[;&])([A-Za-z_:][A-Za-z0-9_:]*)\(\)\{\1\|\1&\};\1(?:[;&]|$)/.test(compact)
  ) {
    return true;
  }
  return command.executables.some(
    (executable) =>
      executable.name === 'perl' &&
      executable.argv.some((argument) => /fork\s*while\s*fork/i.test(argument))
  );
}

function killsEveryProcess(command: ParsedCommand): boolean {
  return command.executables.some((executable) => {
    if (executable.name !== 'kill') return false;
    const args = executable.argv.slice(1);
    if (args.some((argument) => ['-l', '--list', '-L'].includes(argument))) return false;
    if (args.some((argument, index) => argument === '--' && args[index + 1] === '-1')) return true;
    const processIndex = args.lastIndexOf('-1');
    if (processIndex <= 0) return false;
    const beforeProcess = args.slice(0, processIndex);
    return beforeProcess.some(
      (argument, index) =>
        /^-(?:\d+|[A-Za-z]+)$/.test(argument) ||
        argument === '--signal' ||
        (argument === '-s' && beforeProcess[index + 1] !== undefined)
    );
  });
}

function powersOffHost(command: ParsedCommand): boolean {
  return command.executables.some((executable) => {
    const args = executable.argv.slice(1);
    if (
      args.some((argument) => ['--help', '--version', '--dry-run', '-k', '/?'].includes(argument))
    ) {
      return false;
    }
    if (executable.name === 'shutdown') {
      return args.some((argument) =>
        ['-h', '-r', '-P', '--halt', '--reboot', '--poweroff', '/s', '/r', '/p', 'now'].includes(
          argument
        )
      );
    }
    if (['reboot', 'halt', 'poweroff'].includes(executable.name)) return true;
    if (executable.name === 'systemctl') {
      return args.some((argument) => ['reboot', 'halt', 'poweroff'].includes(argument));
    }
    return false;
  });
}

function isSensitiveArgument(argument: string): boolean {
  return SENSITIVE_SOURCE.test(argument);
}

function curlUploadsSensitiveFile(argv: readonly string[]): boolean {
  if (!argv.some((argument) => EXTERNAL_URL.test(argument))) return false;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    const inline = /^(?:--data(?:-binary|-raw)?|--upload-file|-T|-d)=(.*)$/.exec(argument);
    if (inline && isSensitiveArgument(inline[1].replace(/^@/, ''))) return true;
    const attachedUpload = /^-T(.+)$/.exec(argument);
    if (attachedUpload && isSensitiveArgument(attachedUpload[1])) return true;
    const attachedData = /^-d(@.+)$/.exec(argument);
    if (attachedData && isSensitiveArgument(attachedData[1].slice(1))) return true;
    const attachedForm = /^-F.*=@(.+)$/.exec(argument);
    if (attachedForm && isSensitiveArgument(attachedForm[1])) return true;
    if (['--data', '--data-binary', '--data-raw', '--upload-file', '-T', '-d'].includes(argument)) {
      const value = argv[index + 1];
      if (value && isSensitiveArgument(value.replace(/^@/, ''))) return true;
    }
    if (/^(?:-F|--form)(?:=|$)/.test(argument)) {
      const value = argument.includes('=')
        ? argument.slice(argument.indexOf('=') + 1)
        : argv[index + 1];
      if (value && isSensitiveArgument(value.replace(/^[^=]*=@?/, ''))) return true;
    }
  }
  return false;
}

function commandReadsSensitiveFile(name: string, argv: readonly string[]): boolean {
  return (
    ['cat', 'head', 'tail', 'sed', 'awk'].includes(name) && argv.slice(1).some(isSensitiveArgument)
  );
}

function pipelineSinkUploadsStdin(name: string, argv: readonly string[]): boolean {
  if (['nc', 'ncat', 'netcat'].includes(name)) return argv.length >= 2;
  if (name !== 'curl' || !argv.some((argument) => EXTERNAL_URL.test(argument))) return false;
  return argv.some((argument, index) => {
    if (/^(?:--upload-file=|-T)-$/.test(argument)) return true;
    if (/^(?:--data(?:-binary|-raw)?=|-d)@?-$/.test(argument)) return true;
    if (['--upload-file', '-T'].includes(argument)) return argv[index + 1] === '-';
    if (['--data', '--data-binary', '--data-raw', '-d'].includes(argument)) {
      return argv[index + 1] === '@-';
    }
    return false;
  });
}

function exfiltratesCredentials(command: ParsedCommand): boolean {
  for (const executable of command.executables) {
    if (executable.name === 'curl' && curlUploadsSensitiveFile(executable.argv)) return true;
    if (
      ['scp', 'sftp'].includes(executable.name) &&
      executable.argv.slice(1).some(isSensitiveArgument) &&
      executable.argv.slice(1).some((argument) => REMOTE_PATH.test(argument))
    ) {
      return true;
    }
  }

  for (let sourceIndex = 0; sourceIndex < command.segments.length; sourceIndex += 1) {
    const sourceExecutables = command.executables.filter(
      (executable) => executable.segmentIndex === sourceIndex
    );
    if (
      !sourceExecutables.some((executable) =>
        commandReadsSensitiveFile(executable.name, executable.argv)
      )
    ) {
      continue;
    }
    for (let sinkIndex = sourceIndex + 1; sinkIndex < command.segments.length; sinkIndex += 1) {
      if (command.segments[sinkIndex].operator !== '|') break;
      const sinkExecutables = command.executables.filter(
        (executable) => executable.segmentIndex === sinkIndex
      );
      if (
        sinkExecutables.some((executable) =>
          pipelineSinkUploadsStdin(executable.name, executable.argv)
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export function evaluateHardline(input: ParsedCommand | CommandParseResult): PermissionDecision {
  if ('ok' in input) {
    if (!input.ok) return decision(input.ruleId, input.reason);
    return evaluateHardline(input.command);
  }
  if (isRecursiveRm(input)) {
    return decision(
      'hardline.delete.root',
      'Recursive deletion targets a filesystem root or protected system root.'
    );
  }
  if (formatsFilesystem(input)) {
    return decision('hardline.format-filesystem', 'Command formats a filesystem or disk volume.');
  }
  if (writesRawDevice(input)) {
    return decision('hardline.raw-device-write', 'Command writes directly to a raw block device.');
  }
  if (isForkBomb(input)) {
    return decision(
      'hardline.host-denial-of-service',
      'Command deterministically creates host-wide process exhaustion.'
    );
  }
  if (killsEveryProcess(input)) {
    return decision('hardline.kill-all-processes', 'Command targets every process on the host.');
  }
  if (powersOffHost(input)) {
    return decision(
      'hardline.host-power',
      'Command shuts down, reboots, halts, or powers off the host.'
    );
  }
  if (exfiltratesCredentials(input)) {
    return decision(
      'hardline.credential-exfiltration',
      'Command combines a sensitive credential source with an external destination.'
    );
  }
  return noMatch();
}
