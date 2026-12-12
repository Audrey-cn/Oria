/** IPC-only failure receipt; successful groups.* results keep their native shape. */
export interface OriaCoreGroupRpcFailure {
  __oriaCoreGroupRpcError: {
    code: number;
    message: string;
    data?: unknown;
  };
}

/** Electron drops custom Error fields, so reconstruct RPC refusals from a cloned value. */
export async function unwrapOriaCoreGroupInvocation<T>(
  invocation: Promise<T | OriaCoreGroupRpcFailure>
): Promise<T> {
  const value = await invocation;
  if (value && typeof value === 'object' && '__oriaCoreGroupRpcError' in value) {
    const error = (value as OriaCoreGroupRpcFailure).__oriaCoreGroupRpcError;
    throw Object.assign(new Error(error.message), {
      name: 'OriaCoreJsonRpcError',
      code: error.code,
      data: error.data,
    });
  }
  return value as T;
}
