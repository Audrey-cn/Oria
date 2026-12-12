export type ManagedWorktreeState = 'ready' | 'dirty' | 'missing' | 'orphaned' | 'removing';

export interface OriaCoreManagedWorktreeOwner {
  profile: string | null;
  storedSessionId: string;
}

export interface OriaCoreManagedWorktreeProjectIdentity {
  profile: string | null;
  projectId: string;
}

export interface ManagedWorktreeBinding {
  id: string;
  repoRoot: string;
  gitCommonDir: string;
  worktreeRoot: string;
  branch: string;
  baseRef: string;
  baseHead: string;
  head: string;
  state: ManagedWorktreeState;
  createdAt: string;
  updatedAt: string;
  owner?: OriaCoreManagedWorktreeOwner;
  project?: OriaCoreManagedWorktreeProjectIdentity;
}

export interface CreateManagedWorktreeRequest {
  repoRoot: string;
  baseRef: string;
  branchName: string;
}

export interface ManagedWorktreeServiceOptions {
  managedRoot: string;
}

export interface ManagedWorktreeRegistryFile {
  version: 1;
  bindings: ManagedWorktreeBinding[];
}
