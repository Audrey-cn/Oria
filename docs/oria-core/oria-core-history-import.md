# Oria Core 历史导入接口（阶段 3）

入口：`electron/modules/oria-engine/history-import.ts` 的 `importHistory(sourceHome, instanceHome, options)`；也从该目录 `index.ts` 导出。设计依据：`/workspace/newcc-inventory/hermes-isolation/DESIGN.md` 第五、六、七、十一节。

## 阶段 2 调用契约

```ts
import { importHistory } from '../../modules/oria-engine/history-import';

// 此前：持有阶段 2 的实例维护锁，禁止 gateway/REST/ops 启动，关闭所有目标 DB 连接。
// instanceHome 可为阶段 2 的完整暂存 home；每个被选择的 profile 单独调用。
const historyReport = await importHistory(sourceHome, stagedInstanceHome, {
  paths: runtimePaths, // resolveOriaCoreRuntimePaths() 返回值，使用内置 Python 和核心
  signal: abortController.signal,
  snapshotAttempts: 3, // 1..10，默认 3
  maxSourceBytes: 10 * 1024 ** 3, // 主库和 WAL 总大小，默认 10 GiB
  timeoutMs: 10 * 60_000, // 协作取消超时，默认 10 分钟
});
// 此后：把报告纳入阶段 2 的事务记录，再由阶段 2 验证/激活整体 home 和标记完成。
```

路径必须为绝对路径且不含符号链接；源/目标不能相同或互为祖先。调用期间不得开启目标读写连接。导入器自己的 `.history-import.lock` 只串行化历史导入，不能替代阶段 2 的实例维护锁。

本模块只管理 `state.db`，不标记首次导入完成，不复制配置/凭据/附件，不启动 Oria Core。请在阶段 2 的同一暂存事务里调用：这样历史失败时，阶段 2 仍能回滚其它文件。

## 数据与兼容性

支持经过本仓库合成夹具验证的 schema **30、31、32** 结构族。版本来自 `schema_version`，不使用 `PRAGMA user_version`。还检查表/列、视图/trigger 定义、独立 FTS 存储版本；未知对象、未知列、未知 trigger/view 或 FTS 能力拒绝。数字相同不代表兼容。核心升级后需更新 adapter 和夹具，不能自动放宽。

夹具以当前 Oria Core 创建数据库，30 去掉 `last_activity_provenance`，31 去掉 `compression_failure_error`，再由副本迁移恢复。这是兼容结构测试，**没有把真实上游 30/31 发布版本及任意插件库宣称为已验证**。未知版本/能力报 `UNSUPPORTED_SCHEMA`，提示用匹配的原生 Hermes 导出；本阶段没有实现任意 JSONL/envelope 导入。

源文件只用操作系统只读文件句柄复制，不在源目录建立 SQLite 连接，也不复制 SHM。主库/WAL/rollback journal 的身份、大小、mtime、ctime 及两次内容读取围住复制窗口；有非空 rollback journal 或持续变化则有界失败。恢复 WAL、快照、迁移都发生在 0700 私有副本中。不会使用 `immutable=1`、checkpoint 或修复源库。

按会话分批调用内置 importer（每次一个会话），包含 inactive/compacted 消息、工具调用、推理等支持字段，重建目标 FTS 和计数；第二遍连接父子关系。不会复制 channel ownership、queue、admission、worker、活动标签等运行态。

历史导入上限跟随上游 hermes-agent SessionDB，归属为 `runtime/oria-engine/oria_core_state.py` 的 `_IMPORT_MAX_*` 常量：单会话 5 MiB / 10,000 条消息，单次 `import_sessions()` 调用合计 25 MiB / 50,000 条消息 / 500 个会话。**Oria 不放宽这些上限，也不提供绕过方案**（例如跳过过大会话、继续导入其余部分）。超过单会话上限明确拒绝整次导入，不截断；错误码为 `SESSION_LIMIT`（本模块每会话预检和上游 `import_sessions()` 自己的 JSON 度量拒绝都归入此码，非上限校验失败报 `INVALID_HISTORY`）。注意：本模块每次只向 `import_sessions()` 传一个会话，25 MiB / 50,000 条 / 500 会话这些“单次调用合计”闸门在一次完整 home 导入上不会生效——这是已记录的既有行为（测试 `test_imports_more_sessions_than_portability_batch_limit` 固化了 503 会话可导入），不属于放宽决定。`SIZE_LIMIT` 保留给 NewCC 自己的 10 GiB state.db 快照窗口等本地预检：那是 NewCC 预检限制，不是 SessionDB 上限，两者不要混淆。数据库上限不是运行时内存用量承诺。

同 ID 同内容跳过；不同内容保留目标并计入 `conflictSessions`，不覆盖或隐式生成第二份会话。冲突/已删除父会话不作为导入子会话的父节点。目标删除围栏不会被导入复活。不同 ID 的相同标题加稳定后缀，原始/导入后指纹记在目标 `state_meta`，确保再次导入仍幂等；目标修改后会报冲突。完全没有新增会话时不重写目标或制造额外备份。

## 发布、失败与恢复

目标必须没有 `-wal`、`-shm`、`-journal`，否则 `INSTANCE_BUSY`。在目标副本中迁移、合并、校验；整次成功后才发布。已有目标先保存 0600 的 `history-import-backups/<transactionId>.db`，fsync 后通过单次 `os.replace` 发布单个独立 DB，避免两个目录 rename 的中间空档。

普通失败和发布前取消不改变目标 DB。取消通过 SIGTERM 设置协作标记，5 秒后仍不退出才强制终止；已越过提交点的成功报告优先。`IMPORT_INTERRUPTED` 表示未得到可靠结果，可能已提交；`COMMIT_UNCERTAIN` 表示替换已发生但目录 fsync 未确认。两者都必须先检查目标，不能直接恢复旧备份覆盖数据。`HistoryImportError` 携带可选 `helperExit`（历史子进程的退出码/信号，仅元数据），经上层 `diagnostic.helperExit` 透出给排障界面；诊断字段的完整白名单语义见 [一次性导入](oria-core-instance-import.md) 的“失败诊断字段”。

发布后清理失败仍返回成功报告，并通过 `cleanupWarnings` 报告 `staleImportLock`/`staleStagingDirectory`。崩溃残留的锁/暂存目录不自动删除；由阶段 2 在确认无本实例进程/导入进程后恢复，避免误删仍在执行的事务。备份保留和用户清理政策由阶段 2/4 管理。

报告包含 schema、快照窗口、源快照指纹、导入/跳过/冲突/退休数量、父关系断开数量、标题改名数量、未导入类别、私有备份相对路径和清理提示，不含正文、凭据或源完整路径。语义归档、按模型 usage 明细及不能由内置 portability 恢复的 display/origin/title-source/read 标记会列入 `omittedCategories`；有丢失、冲突或退休项时 `completeness: 'partial'`。`history` 只代表受支持逻辑历史字段，不代表整个 Hermes home 的完整恢复。附件内容本阶段不复制，项目外部路径可能失效。

## 验证

- `npm run typecheck`
- `ORIA_CORE_HISTORY_TEST_PYTHON=<具有当前 Oria Core 依赖的 Python> npx vitest run tests/unit/oria-core-history-import.test.ts`
- `<同一 Python> -B -m unittest discover -s tests/python -p test_oria_core_history_import.py`

真实 Python 集成测试默认根据宿主平台和架构选择本仓库准备好的 Python；本地可显式覆盖。缺少内置 Python 时真实集成组会跳过，不能把跳过当作历史导入通过。
