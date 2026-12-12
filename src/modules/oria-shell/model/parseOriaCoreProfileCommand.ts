export type OriaCoreProfileCommand = { kind: 'profile'; targetProfile: string | null } | null;

const QUOTED_PROFILE = /^\/profile\s+(["'])([^\r\n]+)\1$/;
const NAMED_PROFILE = /^\/profile\s+([^\s"']+)$/;

function normalizeTargetProfile(value: string): string | null {
  return value.toLowerCase() === 'default' ? null : value;
}

export function parseOriaCoreProfileCommand(input: string): OriaCoreProfileCommand {
  const command = input.trim();
  if (command === '/profile') return { kind: 'profile', targetProfile: null };

  const quoted = QUOTED_PROFILE.exec(command);
  if (quoted) {
    const targetProfile = quoted[2]?.trim();
    return targetProfile
      ? { kind: 'profile', targetProfile: normalizeTargetProfile(targetProfile) }
      : null;
  }

  const named = NAMED_PROFILE.exec(command);
  if (!named) return null;
  const targetProfile = named[1]!;
  return {
    kind: 'profile',
    targetProfile: normalizeTargetProfile(targetProfile),
  };
}
