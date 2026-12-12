// 主机开发态 Hermes Python 运行时共享解析（2026-11-15 收拢）
// 用途：消除 hermes-instance-upgrade / oria-core-backup-pin / hermes-instance-import /
// oria-core-history-import / hermes-instance-live 等单测里写死
// runtime/python/linux-x64/python/bin/python3.14 开发态路径的重复；按当前
// process.platform/process.arch 推导 runtime/python/<target>/python/bin/python3.14，
// 运行时缺失时用例以 it.skipIf(!hostRuntimeAvailable) / describe.skipIf 跳过。
// 约束：hostPythonExecutable / hostRuntimeAvailable 保留 ORIA_CORE_HISTORY_TEST_PYTHON
// 覆盖优先；resolveHostRuntimePython 为纯推导（不读环境变量，供显式平台/架构参数
// 与 oria-core-runtime-composition.test.ts 复用）；可执行检查用 accessSync X_OK。
import { accessSync, constants } from 'node:fs';
import path from 'node:path';

import { resolveOriaCoreRuntimeTarget } from '../../../electron/modules/oria-engine/paths';

export interface HostRuntimePython {
  hostPythonExecutable: string | undefined;
  hostRuntimeAvailable: boolean;
}

function isExecutable(file: string | undefined): boolean {
  if (!file) return false;
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 纯推导：某平台/架构对应的开发态 Python 可执行文件；不支持的平台为 undefined。 */
export function resolveHostRuntimePython(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch
): HostRuntimePython {
  let hostPythonExecutable: string | undefined;
  try {
    hostPythonExecutable = path.resolve(
      `runtime/python/${resolveOriaCoreRuntimeTarget(platform, arch)}/python/bin/python3.14`
    );
  } catch {
    hostPythonExecutable = undefined;
  }
  return { hostPythonExecutable, hostRuntimeAvailable: isExecutable(hostPythonExecutable) };
}

// 测试入口：ORIA_CORE_HISTORY_TEST_PYTHON 覆盖优先（指定跑 hermes 测试脚本的 Python）。
const resolvedHostRuntime = resolveHostRuntimePython();
export const hostPythonExecutable: string | undefined =
  process.env.ORIA_CORE_HISTORY_TEST_PYTHON ?? resolvedHostRuntime.hostPythonExecutable;
export const hostRuntimeAvailable: boolean = isExecutable(hostPythonExecutable);
