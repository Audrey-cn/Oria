export type OriaCoreRuntimeTarget =
  'darwin-arm64' | 'darwin-x64' | 'linux-x64' | 'win32-arm64' | 'win32-x64';

/** Validated runtime identity threaded from the bundled manifest. */
export interface OriaCoreRuntimeIdentity {
  version: string;
  commit: string;
}

export interface OriaCorePythonArtifact {
  version?: '3.14.11';
  distributionRelease?: '20261208';
  url: string;
  sha256: string;
}

export interface OriaCoreRuntimeManifestV2 {
  schemaVersion: 2;
  oriaCore: {
    version: string;
    commit: string;
    sourceRoot: 'runtime/oria-engine';
    upstreamSourceSha256: string;
    runtimeSourceSha256: string;
    dependencyLockSha256: string;
  };
  python: {
    version: '3.14.9';
    distributionRelease: '20261021';
    artifacts: Record<OriaCoreRuntimeTarget, OriaCorePythonArtifact>;
  };
  buildDependencies: {
    'darwin-x64': {
      openssl: {
        version: '3.6.3';
        url: 'https://github.com/openssl/openssl/releases/download/openssl-3.6.3/openssl-3.6.3.tar.gz';
        sha256: string;
      };
    };
  };
  entrypoint: {
    module: 'tui_gateway.entry';
    protocol: 'jsonrpc-2.0-ndjson';
  };
}

export interface OriaCoreRuntimePaths {
  manifestPath: string;
  sourceRoot: string;
  pythonExecutable: string;
  workingDirectory: string;
}

/**
 * Typed classification of Oria Core `turn.error` events, mirroring the spirit of
 * Codex `codexErrorInfo`. The `error` field on `turn.error` / `turn.failed`
 * events is free-text, so we bucket it into a small enum so the shell repair
 * gate can decide an actionable strategy without parsing English error
 * strings ad-hoc at every call site.
 *
 * Mapping rules live in {@link electron/modules/app-protocol/thread-snapshot.ts#classifyTurnError}.
 */
export type OriaCoreTurnErrorCategory =
  'context-window' | 'rate-limit' | 'auth' | 'network' | 'sandbox' | 'provider' | 'other';

export interface OriaCoreTurnError {
  raw: string;
  category: OriaCoreTurnErrorCategory;
}
