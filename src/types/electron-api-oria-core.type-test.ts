type AssertOriaCoreCreateContract<T extends true> = T;

type PublicOriaCoreSessionCreateInput = Parameters<
  NonNullable<Window['electronAPI']['oriaCore']>['createSession']
>[0];
type PublicOriaCoreProjectCreateInput = Extract<
  PublicOriaCoreSessionCreateInput,
  { workspaceKind: 'project' }
>;
type PublicOriaCoreProjectlessCreateInput = Extract<
  PublicOriaCoreSessionCreateInput,
  { workspaceKind: 'projectless' }
>;

type _ProjectCreateRequiresStoredIdentity = AssertOriaCoreCreateContract<
  PublicOriaCoreProjectCreateInput extends {
    projectId: string;
    cwd: string;
  }
    ? true
    : false
>;
type _ProjectlessCreateHasNoProjectId = AssertOriaCoreCreateContract<
  'projectId' extends keyof PublicOriaCoreProjectlessCreateInput ? false : true
>;
type _ProjectlessCreateHasNoCwd = AssertOriaCoreCreateContract<
  'cwd' extends keyof PublicOriaCoreProjectlessCreateInput ? false : true
>;
type _PublicCreateHasNoManagedWorktreeAuthorization = AssertOriaCoreCreateContract<
  'managedWorktreeAuthorization' extends keyof PublicOriaCoreSessionCreateInput ? false : true
>;
type _PublicCreateHasNoRawManagedWorktreeAuthorization = AssertOriaCoreCreateContract<
  'managed_worktree_authorization' extends keyof PublicOriaCoreSessionCreateInput ? false : true
>;

export {};
