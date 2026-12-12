export type RuntimeShellAuthority = 'oriaCore' | 'unavailable';

export function resolveRuntimeShellAuthority(
  hasOriaCoreApi: boolean,
  reported: 'oriaCore' | 'legacy-dev' | null
): RuntimeShellAuthority {
  if (!hasOriaCoreApi) return 'unavailable';
  return reported === 'oriaCore' ? 'oriaCore' : 'unavailable';
}
