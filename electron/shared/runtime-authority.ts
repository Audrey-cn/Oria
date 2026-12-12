export type RuntimeAuthority = 'oriaCore' | 'legacy-dev';

export function resolveRuntimeAuthority(input: {
  env?: NodeJS.ProcessEnv;
  isPackaged: boolean;
}): RuntimeAuthority {
  const configured = input.env?.NEW_CC_RUNTIME_AUTHORITY;
  if (!configured || configured === 'hermes' || configured === 'oriaCore') return 'oriaCore';
  if (configured === 'legacy-dev') {
    if (input.isPackaged) {
      throw new Error('legacy-dev runtime authority is forbidden in packaged applications.');
    }
    return 'legacy-dev';
  }
  throw new Error(`Unsupported runtime authority: ${configured}`);
}
