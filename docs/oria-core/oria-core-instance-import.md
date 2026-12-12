# Oria Core 首次启动与一次性导入

正式包优先使用 Oria 的 userData，已有安装可沿用原目录，活动实例固定为 `<userData>/oria-core`。主进程在实例未初始化时阻止聊天、REST、ops；renderer 在选择前不挂载聊天壳。首次选择可导入、全新开始或稍后；稍后建立空实例并持久化 deferred 标记，可从设置的运维区重新导入。

## 事务与历史接线

`OriaCoreInstanceImport` 在 `oria-core-control/maintenance.lock` 下执行；普通源文件只以只读句柄访问，不 chmod、移动、修复或执行原生 Hermes。源目录与目标 userData 不得嵌套。硬链接（nlink≠1）以及读取中发生变化的文件仍令整次导入失败；软链接与 FIFO/套接字/设备等特殊文件不再失败，按下节策略跟随或跳过。

事务使用 userData 同文件系统下的私有 `.oria-core-import-<UUID>` 暂存 home；journal 记录 copying、ready、activated。复制/验证成功后先将旧 home 移入 `oria-core-backups/<UUID>`，再发布暂存 home。该双 rename 由持久化 journal 恢复，不声称原子目录替换。已激活实例不会被旧备份静默覆盖；中断暂存目录保留为私有隔离副本，避免删掉仍由历史子进程使用的数据——历史子进程把 pid 写入暂存目录的 `.history-import.lock`，后续清扫据此判断助手是否仍存活。

选中历史时直接调用阶段 3 的 `importHistory(sourceHome, stagedHome, options)`；源没有 state.db 时不伪造历史报告。未知 schema 或损坏 DB 导致整次事务失败，用户可取消历史选项后只导入配置。详见 [历史导入接口](oria-core-history-import.md)。

设置中重新导入会先阻止新请求，等待已进入服务层的调用结束，再停止本实例 gateway、REST、ops；复制现有目标后合并，保留已有非 DB 文件冲突，历史去重/冲突采用阶段 3 语义。普通重复 initialize 返回原报告，不覆盖已有新数据。退出时禁止导入完成后重新启动服务。

## 选择、秘密与执行能力

配置、历史、记忆、计划任务、静态凭据、扩展副本可分别选择。配置使用正向字段白名单；不恢复原生路径、环境覆盖、gateway、MCP 命令等运行配置。记忆包括 `SOUL.md`、`MEMORY.md`、`USER.md` 和 memories。静态 API key 仅在用户勾选后导入允许项，保留 Hermes 原生 `.env` / `auth.json` 池格式；单次 OAuth grant 不复制，需要重新授权。目录 0700、文件在创建时即 0600；没有 Keychain 声明。

skills、plugins、hooks、scripts、cron 只保存在 `imported-disabled` 下，不注册或执行。选中扩展时另存经过凭据过滤的配置副本。IPC 不接受任意源路径，不传文件原文/秘密；仅主窗口可调用，结果只展示文件计数、历史计数、冲突、遗漏类别与跳过条目（相对路径 + 原因代码）。

## 软链接与特殊文件（skipped 报告）

导入根（源 home，如 `$HOME/.hermes`）下被访问到的每个条目按以下策略处理，不再因软链接/特殊文件整体失败：

- **根内软链接**：链接的 `realpath` 落在导入根的 `realpath` 之内（根本身为真实目录；祖先允许软链接，见 K2 校验）时按链接名跟随复制真实内容——文件复制文件内容，目录递归复制。目录循环与重复由 `(dev, ino)` 已访问集合拦截：解析到自身祖先或正在/已经遍历过的目录的目录软链接跳过，原因 `SYMLINK_LOOP`；两条链接指向同一目录时只跟随第一条。内容由内置 Python 复制助手在钉住的目录描述符树内读取（见下节）：`O_NOFOLLOW` 打开、fstat 身份括合（dev/ino/size/mtime/ctime/nlink）+ 双遍 sha256（1 MiB 流式块，两遍之间 `lseek` 回起点），任何不一致以 `SOURCE_CHANGED` 失败。
- **叶子文件槽必须是普通文件**：`SOUL.md`/`MEMORY.md`/`USER.md`/`config.yaml`/`.env`/`auth.json` 以及扩展归档的 `config.yaml` 副本，在软链接解析**之后**必须仍是普通文件——解析到目录（无论是真实目录还是链接到目录）都保留原有整次失败 `UNSAFE_PATH`（诊断 entry 为槽名），绝不会把目录内容塞进文件槽、也不会绕过对应的脱敏器（`sanitizeConfig`/`sanitizeEnv`/`sanitizeAuth`/`sanitizeArchive` 仍作用于跟随到的普通文件内容）。FIFO/套接字/设备在这些槽上仍按 `SPECIAL_FILE` 跳过。
- **根外软链接**（如 iCloud 把目录搬出家目录后留下的链接）跳过，原因 `SYMLINK_OUTSIDE_ROOT`；**悬空链接**（解析 ENOENT/ENOTDIR）跳过，原因 `SYMLINK_BROKEN`；解析 ELOOP 跳过，原因 `SYMLINK_LOOP`；**FIFO/套接字/块设备/字符设备**（含链接目标为此类）跳过，原因 `SPECIAL_FILE`。跳过条目不影响其余内容正常导入，不会跟随软链接去读写根外内容（并发换链的边界见下节）。
- **报告**：`InstanceImportReport`/`OriaCoreImportSummary` 携带 `skipped?: Array<{ path, reason }>`（path 为导入根内 POSIX 相对路径，绝不含绝对路径或链接目标；最多 100 条）与 `skippedTotal`（真实总数）。首启完成报告与设置页重新导入报告在 `skipped` 非空时显示提示：数量、逐条相对路径 + 本地化原因，以及“可将内容复制到 Hermes 目录后重新导入”的建议。
- **路径校验（K2）**：`directories()` 先 `realpath` 解析角色路径，再校验**解析后**链上的中间组件都是真实目录（不是软链接、不是普通文件）；macOS `/var`、`/tmp` → `/private`、`mktemp -d` 这类**祖先**软链接不再拒绝。角色**叶子**（源 home、实例 home、`oria-core-control`、`oria-core-backups`）本身是软链接或不是目录仍整次失败 `UNSAFE_PATH`（entry 为角色名 `source-home`/`instance-home`/`user-data`，解析后祖先异常用 `source-ancestor`）。源与 userData 的嵌套互斥在解析后路径上判定。硬链接（nlink≠1）仍整次失败 `UNSAFE_PATH`；重新导入的 `copyTarget` 复制现有实例 home 仍严格拒绝软链接（实例 home 本身也不得是软链接）；Python 历史导入的 `safe_directory` 同样先解析后校验，叶子软链接仍真实失败。真实错误（坏 DB、schema 过新、源忙碌、I/O 错误、超限、硬链接、SOURCE_CHANGED）仍整次失败并保留 #73 诊断。

## 源读取的祖先换链防护（dir_fd 遍历）

复制/暂存由捆绑的 Python 助手 `import-copy.py` 完成（spawn 方式与历史导入助手一致：内置解释器 `-I -B`，JSON 走 stdin/stdout）。助手**不以路径名读取源内容**，而是在钉住的目录描述符树内逐段打开：导入根（重新导入时另含现有实例 home）与暂存根先 lstat 拒绝非真实目录叶子，再 realpath 展开合法祖先别名，从 `/` 开始逐组件以 `openat + O_NOFOLLOW|O_DIRECTORY` 打开，最终 fd 的 dev/ino 必须与最初叶子 lstat 一致，才钉住 fd，之后每个组件都用 `openat(dir_fd, 名字, O_NOFOLLOW|…)` 打开；绝不经含未钉住祖先的路径名跟随软链接。目标写入同样走 `dir_fd` + `O_EXCL` + `O_NOFOLLOW` 落进暂存树。文件打开后先将 dev/ino/size/mtime/ctime/nlink 与分类 stat 比较，并对实际 fd 大小再次执行解析/数据库上限检查，再读取或写入。文件内容 1 MiB 流式复制，双遍 sha256 之间 `lseek` 回起点，并以 fstat 的 dev/ino/size/mtime/ctime/nlink 括合身份；目录在进入前、递归后、遍历完成时反复复验根身份与 fstat 稳定性。任何不一致整次失败 `SOURCE_CHANGED`。

- 初始 pin 的 `realpath` 用于展开祖先别名；遍历中的 `realpath` 只用于**分类判定**（根内跟随 / 根外跳过）与映射复验；内容读取始终是相对钉住根的 fd 操作。把祖先换成指向根外的软链接、或把目录重命名走，都只会让 `openat` 失败（`SOURCE_CHANGED`）或把链接判为根外跳过，不可能把根外字节带进暂存树。
- 测试钩子（`beforePinRoot`、`beforePinStage`、`afterSymlinkResolve`、`afterDirectoryVerified`）在遍历中途把控制权交还 TS 测试执行换链；初始 pin 与遍历换链的确定性测试证明换链后整次 `SOURCE_CHANGED`、暂存树内没有任何根外字节。

**保证范围（如实说明）**：

- 初始 pin 通过解析后路径逐组件打开及原始叶子身份比对拒绝换链；pin 成功后的 fd 绑定目录对象，目录被重命名后仍绑定原对象；换链后同一 `openat` 要么仍指向钉住根内的对象、要么打开失败，读不到根外内容。
- 分类判定（`realpath`）与后续 `openat` 之间并非原子：判定时在根内的链接可能已被换到根外。fd 遍历保证这种情况下**读到的只能是钉住根内的既有内容或直接失败**（换出根外即打不开/映射复验不符 → `SOURCE_CHANGED`），不会引入根外数据。
- 能制造这些竞态的进程必须对导入根有写权限并同用户身份运行；这样的进程本来就能直接读写那些内容，fd 遍历解决的是“导入助手被诱导复制根外字节”的完整性问题，不是跨用户越权。

残余：换链失败发生在暂存目录已创建之后时，随事务放弃的私有暂存目录里可能留下空目录名；提交、回滚或下一次 `recover()`（journal 已消失且暂存目录的 `.history-import.lock` 无存活 pid）会清扫 `.oria-core-import-<UUID>` 残留。崩溃后到下一次 initialize/status 之前残留可能短暂可见。

## 失败诊断字段

导入/全新开始失败的结果可附带可选 `diagnostic`（类型见 `electron/shared/oria-initialization.ts` 的 `OriaCoreImportDiagnostic`），在 `code` 与 `error` 文案完全不变的前提下纯增量暴露失败面：`stage`（stop/validate/lock/recover/space/copy/history/commit/rollback/upgrade/unknown）、`reason`（UNSAFE_PATH、SOURCE_MISSING、SOURCE_BUSY、SOURCE_CHANGED、SIZE_LIMIT、INSUFFICIENT_SPACE、UNSUPPORTED_SCHEMA、INVALID_DATABASE、CONFIG_PARSE、IO_ERROR、IMPORT_FAILED 等公开代码），可选 `errno`（仅 `E[A-Z0-9]{1,15}` 形态）、`syscall`（白名单）、`entry`（相对源/实例 home 的首段文件名，白名单外折叠为 other；路径校验失败用角色标签 source-home/source-ancestor/instance-home/user-data）、`helperExit`（复制/历史子进程退出码或信号）、`report`（copiedFiles/archivedFiles/keptConflicts 计数）。字段在 `toImportFailure`/`sanitizeImportDiagnostic` 一次性白名单化，绝不含绝对路径、外来文件名、错误消息、栈、SQL、配置值、环境变量或令牌。renderer 在错误文案下方渲染语言中立的一行 `stage · reason · entry`（`data-oria-core-import-diagnostic`），不新增 i18n 键。历史子进程失败时 `helperExit` 只带退出元数据，见 [历史导入接口](oria-core-history-import.md)。

## 当前边界

- 当前导入根 home；命名 profiles、附件与未知文件明确列为遗漏，不自动扫描或激活。
- 配置采用保守白名单，MCP/插件等执行配置只能人工审阅后重新设置。cron 作为禁用归档保存，不恢复活动任务。
- 非 DB 文件不再有 16 MiB/文件、128 MiB/树、5000 文件的硬边界；一般文件流式复制（1 MiB 块）。仍有防护：路径深度 > 64、config.yaml/.env/auth.json 解析缓冲 > 32 MiB、journal/marker > 1 MiB 均为 SIZE_LIMIT；YAML 别名展开上限 maxAliasCount 100（与 yaml 包默认一致，别名炸弹仍 CONFIG_PARSE）；≥2 GiB 单文件只在报告 `largeFiles`（最多列 16 条）与 UI 中告警，不拒绝；列表被截断时 `largeFilesTotal` 携带真实总数，UI 另起一行显示未列出的数量。目标 DB 单独流式复制，沿用历史大小上限。失败（含残余 SIZE_LIMIT）保留目标。
- 导入前预估总量并检查可用空间：required = 复制字节 + 历史工作余量（2× 源 state.db + 1× 目标 state.db），headroom = max(10% required, 512 MiB)；available < required + headroom 时在写 journal、建暂存目录之前以 INSUFFICIENT_SPACE 拒绝（F-3），`diagnostic.space` 暴露 neededBytes/availableBytes/headroomBytes。Python 快照沿用同一策略（2× 总量 + 同式 headroom）。
- 复制进度向所有注册窗口广播（processed/total 文件与字节）；主窗口可取消，取消与失败同路回滚到导入前状态，不留 journal 或半成品实例，结果 reason 为 CANCELLED。
- 私有备份（`oria-core-backups/<UUID>`）暂不自动清理；后续需补容量/保留策略。中断的 `.oria-core-import-<UUID>` 暂存目录在提交、回滚或下一次 `recover()` 确认 journal 已消失后自动清扫：仅匹配该命名模式的真实目录可能被删，且暂存目录的 `.history-import.lock` 记录的 pid 仍存活（或锁不可读）时保留；非匹配名、实例 home、`oria-core-control`、`oria-core-backups` 与仍被活动 journal 引用的暂存目录绝不删除。全目录跨文件的一致性要求原生端停止写入；本实现提供逐文件稳定性检查及阶段 3 的 DB 快照窗口。
- 提交文件标记代表事务已激活；后续 gateway 启动失败由现有运行时修复流程处理，不误报为文件导入回滚。
- 真实 GUI 退出中取消/回收历史子进程、macOS 签名包与并存 GUI 验收仍需专门环境；崩溃后依靠 journal 和隔离目录恢复。
