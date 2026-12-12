import { ORIA_CORE_IPC_PROTOCOL } from '../../../../electron/shared/oria-core-ipc-protocol';

export async function listOriaCoreProfileScopes(): Promise<Array<string | null>> {
  const profiles = await window.electronAPI.oriaCore.listProfiles();
  return [null, ...profiles];
}

// A long-running desktop process can predate a hot-updated renderer. Older
// invoke schemas accept strings but reject the explicit null default scope.
export function isLegacySessionListScopeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error;
  return (
    typeof message === 'string' &&
    /^(?:Error invoking remote method 'oria-engine:list-sessions': (?:Error: )?)?Invalid Oria Core session list options\.$/u.test(
      message
    )
  );
}

type SessionReader = Pick<typeof window.electronAPI.oriaCore, 'listSessions' | 'getIpcProtocol'>;
type DefaultEncoding = 'probe' | 'nullable' | 'alias';
const encodings = new WeakMap<SessionReader, Promise<DefaultEncoding>>();

async function negotiateDefaultEncoding(api: SessionReader): Promise<DefaultEncoding> {
  if (api.getIpcProtocol === undefined) return 'probe';
  if (typeof api.getIpcProtocol !== 'function') throw new Error('ORIA_CORE_IPC_PROTOCOL_MISMATCH');
  let protocol;
  try {
    protocol = await api.getIpcProtocol();
  } catch (error) {
    // A reloaded preload may know the channel before the running main does.
    if (
      error instanceof Error &&
      /^(?:Error invoking remote method 'oria-engine:get-ipc-protocol': (?:Error: )?)?No handler registered for 'oria-engine:get-ipc-protocol'$/u.test(
        error.message
      )
    )
      return 'alias';
    throw error;
  }
  const capabilities = protocol?.capabilities;
  if (
    protocol?.version !== ORIA_CORE_IPC_PROTOCOL.version ||
    !capabilities ||
    typeof capabilities !== 'object' ||
    Array.isArray(capabilities) ||
    (capabilities.nullableSessionListProfile !== undefined &&
      typeof capabilities.nullableSessionListProfile !== 'boolean')
  ) {
    throw new Error('ORIA_CORE_IPC_PROTOCOL_MISMATCH');
  }
  return capabilities.nullableSessionListProfile ? 'nullable' : 'alias';
}

function defaultEncoding(api: SessionReader): Promise<DefaultEncoding> {
  const cached = encodings.get(api);
  if (cached) return cached;
  const lookup = negotiateDefaultEncoding(api).catch((error) => {
    encodings.delete(api);
    throw error;
  });
  encodings.set(api, lookup);
  return lookup;
}

export async function readOriaCoreSessionPage(
  api: SessionReader,
  archived: 'exclude' | 'only',
  profile: string | null
): ReturnType<SessionReader['listSessions']> {
  // Omission means *all* profiles. Never omit this field to handle an older
  // main process, or fall back from a named profile to a different owner.
  if (profile !== null && (typeof profile !== 'string' || !profile.trim())) {
    throw new Error('PROFILE_MISMATCH');
  }
  const encoding = await defaultEncoding(api);
  if (window.electronAPI?.oriaCore !== api) throw new Error('STALE_GENERATION');
  const scope = profile === null && encoding === 'alias' ? 'default' : profile;
  try {
    return await api.listSessions({ archived, profile: scope });
  } catch (error) {
    if (
      encoding !== 'probe' ||
      scope !== null ||
      !isLegacySessionListScopeError(error) ||
      window.electronAPI?.oriaCore !== api
    )
      throw error;
    const page = await api.listSessions({ archived, profile: 'default' });
    encodings.set(api, Promise.resolve('alias'));
    return page;
  }
}
