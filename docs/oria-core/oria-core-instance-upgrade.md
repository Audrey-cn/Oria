# Oria Core 升级备份与降级保护

启动顺序：阶段 2 初始化 journal 恢复 → 阶段 4 维护锁、备份/兼容检查 → gateway / REST / ops。恢复发生在 supervisor/sidecar/ops 构造器创建 scratch 目录之前，防止 rename 空档被误填为空目录。App 版本来自 Electron，核心版本与 commit 来自内置 manifest；schema 来自 `schema_version` 表，不使用 `PRAGMA user_version`。能力检查复用阶段 3 的表/列、trigger/view 和 FTS 布局校验。

`prepareOriaCoreUpgrade(instance, options, identity)` 复用阶段 2 `OriaCoreInstanceImport.lock()` 与阶段 3 Python 快照、完整性、能力检查、fsync、隔离环境和子进程协议。Python worker 另有 PID 锁，父进程退出而 worker 尚存时拒绝第二个 worker；死 worker 的锁在持有维护锁时回收。不调用原生 Hermes，不连接、迁移、清理或修改 `~/.hermes`。

桌面端优先读取 `.oria-compatibility.json`、`.oria-initialized.json`、`.oria-backup.json` 和 `.oria-recovery.json`。对应文件缺失时才读取 beta.6 / beta.7 的 `.newcc-*.json`。新写入使用规范名称。更新活动实例时，兼容记录原子落盘后才移除旧记录，旧初始化标记在规范标记缺失时原子改名。新快照只在备份目录生成备份标记，SHA-256 清单排除备份标记自身。历史快照可以继续列出、固定、解除固定、恢复及按保留策略删除。固定操作原子更新快照已有的元数据文件名。

仅桌面 App 版本变化或需要接管旧标记时，升级器逐个检查根目录和命名 profile 的已知安全边界、数据库版本和 FTS 能力。protocol、核心 version、commit、schema 与 FTS 存储版本一致，且所有库均兼容时，只更新必要的元数据。这个分支不遍历实例内容、不要求实例体积四倍的剩余空间，也不创建升级备份。有 WAL 等 sidecar 时沿用离线快照校验及其独立空间检查，繁忙或不能安全快照的库仍会阻止启动。计划、恢复、未完成的 journal 及真正的核心升级继续执行完整预检。

### 根实例和命名 profile 的路径策略

| 层级               | 处理                                                                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 管理目录与核心状态 | home、control、backups、profiles、各 profile 和扩展根必须是真实目录。数据库及 sidecar、配置、凭据、标记和持久状态拒绝符号链接、重解析点和多重硬链接文件。                                                             |
| 可重建状态         | 跳过 browser-profile、cache、tools、installs、image_cache、audio_cache、plugin-update-checks、runtime、进程状态和 profile 日志。根日志只保留安全打开的 `logs/runtime-forensics.jsonl`，目录权限 0700，文件权限 0600。 |
| 用户扩展           | skills、plugins、hooks、scripts 内的链接只读取链接文本。快照不包含链接或目标内容。真实升级在私有 stage 完成写入后尽力重建链接。允许的普通硬链接文件复制为独立文件。                                                   |
| 其余持久内容       | 严格验证目录与文件类型，逐文件复制、校验并计入空间预算。任意其他嵌套位置的 state.db 将阻止升级。                                                                                                                      |

真实升级预检实例体积四倍加 32 MiB 的空间。数据库快照另沿用阶段 3 的空间和稳定性检查。根 `state.db` 与每个 `profiles/<name>/state.db` 都在写入备份前单独检查降级风险和 schema 能力。快照包含各自合并了 WAL 的数据库及其 SHA-256。私有 stage 对每个库执行 SessionDB 迁移、checkpoint、DELETE 日志模式、完整性校验、会话与消息行数核对，再发布实例。恢复时验证同一份清单，并保留命名 profile 的目录结构。

备份完成、落盘并写文件 SHA-256 清单后，才在另一个完整 home 副本迁移。校验数据库、外键、能力及会话/消息数量，再通过双 rename 发布；旧 home 在发布完成后清理。备份失败或迁移失败不会修改活动 home。升级 journal 位于 `oria-core-control/upgrade-journal.json`，记录 copying/ready/activated 和 from/to 身份。rename 空档只恢复同事务的旧 home；已有活动 home 时永不自动用旧快照覆盖。中断 stage 保留隔离，不复用。激活后的 gateway 健康状态仍由现有 supervisor 管理，启动失败进入 repair，不自动回滚覆盖新数据。

## 升级后活动 home 的不变量：内容不变

真实升级（stage 迁移并发布为新活动 home）之后，备份目录之外的活动 home 内容只要求逻辑内容不变，不再保证逐字节一致：

- `state.db` 允许 SQLite 文件头字段变化：file change counter、version-valid-for 等计数字段，以及 WAL 模式的活动 home 升级后被规范为 rollback journal（`journal_mode=DELETE`）时文件头第 18/19 字节（读/写格式版本，WAL=2、rollback=1）的变化；schema cookie 属于 schema 的一部分，不在允许范围内。原因：升级会把 stage 副本用 SessionDB 打开执行 `wal_checkpoint(TRUNCATE)` 与 `journal_mode=DELETE`（`instance-upgrade.py` `upgrade_run`），再 rename 进活动 home。同一 schema 版本下 schema 与全部行数据（含 `sqlite_sequence`）必须逐行一致（旧 schema 迁移有其独立用例，不在本不变量内）。测试按完整、不过滤的 `iterdump` 逻辑比较断言，不断言字节相等。
- `upgrade_copy` 顶层排除项在升级后的活动 home 中被删除属预期：`cache/`（如 `cache/schema_columns.json`）、`logs/` 下除 `runtime-forensics.jsonl` 以外的文件、`gateway.pid`、`gateway.lock`、`gateway_state.json`，以及 `state.db-wal` / `state.db-shm` / `state.db-journal`（这些 sidecar 的内容已在 stage 迁移时合并进 `state.db`）。崩溃取证 `logs/runtime-forensics.jsonl` 若升级前是真实 `logs/` 目录下的正规文件，则必须随活动 home 逐字节保留（权限 0700/0600）。
- `.oria-compatibility.json` 按设计更新为新身份；`.oria-backup.json` 不得出现在活动 home（见上文元数据边界）。
- 其余普通文件（config.yaml、memories、凭据等）必须逐字节一致。

拒绝与无操作路径保持更强保证：`DOWNGRADE_BLOCKED`、`planOnly`、`checkOnly` 等没有发生真实升级的路径下活动 home 逐字节不变。测试中的字节断言针对的正是这些路径，是对「内容不变」的更强约束，不是被放宽的对象。

升级备份位于 `oria-core-backups/upgrade-<UUID>`。保留最早基线、最近两份升级快照及所有 `pinned:true` 的快照。阶段 2 备份不在本策略中删除；异常清理失败保守多留，不使已提交升级回滚。`pinned` 为离线备份元数据标记，设置 → 运行时的「升级备份」小节（PR-6）按时间倒序列出升级快照并支持置顶/取消置顶。

`oria-core-backups/` 另有全局字节上限（默认 20 GiB，`backupCapBytes`，生产校验不得低于 10 GiB 单备份上限；小上限仅限显式测试选项 `allowSmallBackupCapForTests`）。计量为目录下所有直接条目（含阶段 2 备份与杂项）的 lstat 字节总和：普通文件计 `st_size`，symlink/特殊文件只计链接自身、绝不跟随，不计目录 inode 开销。删除计划为纯函数、在任何变更前一次性算出并在激活后原样执行：先计数保留（最近两份、最早基线、全部 pinned），再按最旧优先删除非 pinned、非最新、非最早的候选快照，直到总量含待创建备份回到上限内；最新快照、最早基线与 pinned 永不进入计划。创建备份前若整个计划执行后受保护总量加新备份（`upgrade_size(home)`）仍超上限，则以 `INSUFFICIENT_SPACE` 拒绝升级（提示含 20 GiB 上限与"未修改"）；此时不静默删除、不创建备份、不动实例，也不新建 `oria-core-control/` 或 `oria-core-backups/`（它们尚不存在时）。（生产路径上 TypeScript 维护锁和 Python worker 锁仍可能为锁文件创建 `oria-core-control/`；`oria-core-backups/` 只在真正开始写备份时创建。）删除只经守卫执行器，全程锚定一次打开的备份根目录 fd（O_NOFOLLOW|O_DIRECTORY，fstat/lstat 身份核对）：id 须 canonical UUID，目标经 dir_fd lstat 须为真实目录且 (st_dev, st_ino) 与计划期一致，并经快照 fd O_NOFOLLOW 重读 `.oria-backup.json` 拒绝 pinned 或 id 不符；内容删除经该已校验 fd 以 dir_fd 方式递归（内部 symlink 只 unlink、绝不跟随），最后在 lstat 身份吻合后按名 rmdir，并以仍打开的快照 fd 的 nlink 是否降到 0 确认成功：只有本 inode 被摘除才回报成功。Linux 无法通过 `/proc/self/fd` 或 `unlinkat(AT_EMPTY_PATH|AT_REMOVEDIR)` 对目录做按 inode 的 rmdir。因此在最后一次 lstat 与 rmdir 之间若被换成同名空目录，该空目录可能被删掉，但 nlink 检查会回报失败、已清空的原 inode 仍保留；没有备份内容丢失。这是已知的同 uid 残留竞态。目标被换、元数据翻 pinned 只能导致跳过；父目录被替换时只可能删到锚定根内已校验的原快照，永不指向外部；能力缺失（fd open/lstat/unlink/rmdir 或 fd scandir）则零删除。pinned 翻转的决定与删除所有权由维护锁串行（PR-6 的 pinned UI 必须取该锁）。`planOnly` 与真实运行同决策：no-op 返回空计划，不可行同抛 `INSUFFICIENT_SPACE`；报告按实际成功删除呈现（跳过/失败者留在 `backups`），另附 `backupBytes`/`capBytes`，不含路径。非 canonical UUID 的 `upgrade-*` 条目计为不可删除的固定字节。

数据库 schema 超过内置版本、兼容记录协议/schema/FTS 存储版本更新、未知同版本结构或损坏库均禁止 writer 启动，包括 doctor、REST 与 lazy RPC。主进程返回脱敏错误，已有 repair gate 显示中文提示和备份入口。不能通过重新导入/全新开始绕过保护，不降低 schema 数字，不删除新 trigger。

恢复通过已有主窗口初始化 IPC，参数 `mode:'restore', backupId:<UUID>`；renderer 不能传路径。主进程停掉全部子进程并持有维护锁，校验备份完整文件集合、逐文件 SHA-256 和 DB 兼容性（拒绝清单外文件及 DB sidecar），生成 `oria-core-recovered-<UUID>` 独立 home。UI 显示备份时间、schema、后续数据缺失提示和恢复目录名称；当前实例保持不变，不自动启动恢复实例或覆盖最新数据。恢复成功后，活动 home 自己的 gateway（不是恢复实例）按 F-2 规则自动重启：恢复前在运行（ready/starting/restarting，含崩溃退避等待）则维护结束后恰好自动重启一次，恢复调用在返回前等待这次重启尝试结束（启动失败不改变恢复结果 `{ok:true}`，由 supervisor 的既有状态与修复闸呈现）；恢复前已停止、崩溃或处于 invalid（修复闸/失败覆盖）状态则保持停止；恢复失败不重启；恢复时若另有维护（另一次 initialize 或置顶）在进行，重启推迟到全部维护结束后执行，且全程只有一个 Gateway（PR-3 并发保证不变）。切换（switch）行为不变：只置 `restartRequired` 等待应用重启，不在进程内重启。恢复失败仅返回原有 `RESTORE_FAILED` 结果，仍刷新备份列表，不新增或覆盖 `upgradeFailure`：原有 `DOWNGRADE_BLOCKED` 等修复闸保持原样，可不重启应用直接重试真实备份；原本健康的 gateway 停止后保持 `stopped`，无新增 failure。缺少 `backupId` 的恢复或缺少 `instanceId` 的切换在进入维护和停止进程前返回原有 `BACKUP_REQUIRED` / `INSTANCE_REQUIRED` 错误，不影响正在运行的 gateway。fresh/import 维护（包括失败回滚）仅在维护前已初始化、无升级失败且 runtime 为 `stopped` 时保留停止状态；首次 fresh/import 仍启动 gateway，ready/starting/restarting/crashed 仍在维护后尝试启动。设置 → 终端执行，以及运行时修复页，提供“恢复实例切换”。列表只展示具有完整恢复标记的本 userData 恢复目录，原实例也有固定 UUID；renderer 仅传 UUID，不传目录。用户明确确认后，主进程关闭调用门禁、等待已有调用结束并停止 gateway、REST 与 ops，在同一维护锁内对候选实例做只读快照兼容性检查，再原子写入 `oria-core-control/active-instance.json`（0600）。切换后重启 NewCC，启动重新构造 home、logs、scratch 及所有运行时服务。旧实例不删除、不覆盖；设置里可以切回兼容的原实例。不兼容的原实例继续保留，需匹配版本才能启动。

选择提交前失败不会改活动选择；提交后即使目录 fsync 或锁清理异常，也保持门禁关闭并重启，不恢复旧路径 writer。崩溃后选择文件为旧或新完整记录，两边数据都保留。切换预检不创建候选升级 journal，实际升级在选定实例的下一次启动完成；禁止跨越未恢复的维护 journal 切换。已选恢复目录在升级/导入 rename 空档中暂时缺失时，启动允许既有 journal 先恢复，避免过早拒绝加载。原 home 仍是 `<userData>/oria-core`，活动副本使用自己的 `oria-core-recovered-<UUID>` 路径，共享控制目录与备份目录。

加密备份、GUI 新旧 DMG 来回安装、真实断电和 macOS 签名包验收仍需后续验证。
