# 设计：用真实挂载替换「假占位目录」驱动的一切

**状态**：已实现并发布（0.23.0）。本文保留设计与取舍记录；文中每一处「实施后修正」标出了与初版设计分叉的地方。
**前置**：`~/.dsh/remote-mount/`（rclone + FUSE 工具，已在本机实测通过：git status / log / diff / add / commit 全通）。
**目标**：把插件里**因为本地目录是空的**才存在的缓存、暂存、探针、carve-out 全部换成以真实挂载为前提的实现。

---

## 0. 先划清边界：挂载**不能**替换什么

这一点必须先写，否则后面所有改动都会跑偏。

插件的能力分三层，只有第一层受「本地路径真假」影响：

| 层 | 内容 | 挂载能替代吗 |
| --- | --- | --- |
| A. 本地视图 | 左侧文件树、`@` 补全、git 面板等第三方插件的 `node:fs` | **能**，这正是挂载要解决的 |
| B. 会话执行世界 | `bash`、`read`、`write`、`grep` 走 SSH + 远端沙箱 | **不能，也不该**。这是本插件相对 dsh-remote 的核心优势 |
| C. 权限与审批 | `read-only` / `workspace-write` / `danger-full-access`、审批卡片、主机指纹 | **不能**。挂载是绕过沙箱的本地写入通道 |

结论：挂载解决 A，A 解决后可以**删掉一批为 A 打补丁的代码**；B 和 C 保持原样，并且新增一项责任——**挂载是本地可写通道，必须受 C 管辖**（见 §5）。

---

## 1. 现有机制盘点：哪些是「因为路径是假的」

逐项核对源码，共 7 处。前 5 处可直接退场，后 2 处必须保留但要改造。

### 1.1 `present` 交付快照 —— 可大幅简化（不能删）

`src/present-cache.ts`（429 行）+ `src/execute.ts` 的 `stagePresentFiles` / `writePlaceholder` + `src/index.ts` 的 `presentSnapshotRoundTrips` 探针。

**为什么存在**：`present` 调的是 `ctx.fs.lstat/resolve/stat`（不是 `node:fs`），所以**远端文件本来就能被 `present` 接受**——插件把 `resolve` 的 `targetKey` 保持为占位拼写，`processPath` 也返回占位路径，往返成立。这意味着「交付远端文件」在**不挂载**的今天就是可行的，`present-cache` 存在的原因不是约束不成立，而是下面这个：

窗口期。`present` 在工具调用时只记录一个**路径字符串**；卡片是用户**之后**才点开的。占位路径在今天是空目录，点开时那里没有字节——所以就先把字节复制过去，「免得点开时没有」。

注意这是**为绕过空目录而做的补丁**，不是产品语义。上游工具的契约是：

> `path: "Path of an existing regular file. Relative paths use the Session working directory."`
> ——`dsh-tool-present/lib/index.js`

它交付的是**一个文件路径**，不是一份字节快照。`present` 记录路径、卡片按路径打开，用户看到的就是那个路径**此刻**的内容。快照的「冻结」是插件自己加的一层，上游从来没有这个承诺。

**挂载带来什么**：先说清楚今天的状态——`present` 现在**已经能用**（`lstat`/`resolve`/`stat` 全被接管，`targetKey` 与 `processPath` 都是占位拼写，往返成立），只是因为占位目录是空的、卡片要等用户之后点开，才必须预先把字节复制过去。

挂载之后占位路径上真的有文件了，于是：

- `lstat` / `stat` 本来就走 SFTP，不变；
- `resolve` 的 `targetKey` 仍是占位拼写，不变；
- 但**卡片点开时**，`openVerified` 那一串 `processPathFromHostPath` → `resolve` → `processPath` 的校验，在挂载下要么继续走远端实现（因为 `resolve` 仍把占位路径判成 remote），要么——如果读路径改成「挂载可用就走本地」（§1.2）——**整条都变成对本机真实文件的校验**，天然通过。

所以**交付不再需要预复制**：挂载挂的就是远端目录，`present` 拿到的占位路径本来就指向本机可开的真实文件。

> **两处自我修正**（上一版写错，已核实并改正）：
> 1.「卡片走 `node:fs`、必须本地有字节才能成功」是**错的**。卡片走 `workspaceFiles.stat` → `ctx.fs`，插件已经接管，远端文件一直可以交付。
> 2. 「`present` 的复杂度来源全部是预复制」也不准确。内容寻址、`publish`、`sameContent`、`enforceBudget` 确实是预复制的产物；但 `lexicalPath` 的 carve-out（§1.4）存在的理由是「快照是远端 cwd 下唯一真实存在的本机路径」，它也会随挂载一起消失。

**能删的**：
- `present-cache.ts` 整个内容寻址体系（`targetFor` / `publish` / `sameContent` / `enforceBudget` / `sanitizeSnapshotName`）→ 只剩 `createTemp` + TTL 清理
- `execute.ts` 的 `writePlaceholder`（占位落盘那条腿）
- `index.ts` 的 `presentSnapshotRoundTrips` / `presentProbe`（§1.4 的 carve-out 退场后探针失去意义）
- `router.ts` 的 `PRESENT_CACHE_DIR` / `presentCacheRoot` / `isPresentCachePath`，以及 4 处调用点的守卫（`index.ts:1937/1974/2535`、`remote-fs.ts:1814`）

**不能删的**：卡片打开是异步的、可能很久以后，而挂载可能已经断开。所以仍需一个**降级副本**：挂载不可用时退回现有快照机制。这就是为什么是「简化」而不是「删除」。

> **设计决定 D1**：`present` 走「挂载优先、快照兜底」。探测方式从「写探针文件跑往返」简化为「`stat` 一下占位路径是否可读且 mtime 在挂载上」——一次 `lstat` 而不是写文件。

### 1.2 左栏文件树 / `@` 补全 —— 可删

`src/remote-fs.ts` 里 `workspaceFiles.list` 的远端覆写（约 2269 行文件的主体）。

**为什么存在**：`installRemoteFs` 已经把 `resolve` / `lstat` / `stat` / `listDir` / `readBytes` / `watch` 等全部 `ctx.fs` 方法换成了远端实现。所以**右侧文件树**能列远端。
但**左侧**的 `workspaceFiles.list` 和 `@` 补全**根本没被接管**——`README.md:34/136/213/285` 和 `docs/advanced.md:218` 都明写了这一点，源码里也确实没有挂 `fileReferences` 或 `workspaceFiles`（对照 dsh-remote 的 `file-reference.js`、`workspace-files-remote.js`，它专门补了这两个面）。

所以准确说法是：**不是「插件把它重定向到 SFTP」，而是「两个面压根没接」**，它们走核心默认实现，直接读本机路径 → 读到一个空目录。

**挂载带来什么**：占位路径就是真实远端目录，那两个**没接的面不用接就自动正确了**——这是挂载相比「再写两个 service 覆写」的最大优势：不用为第三方/核心的每个消费方都补一遍。

**怎么改**：
- 保留 `installRemoteFs` 的**写入/版本/沙箱**部分（那是 B 层能力，会话 `write`/`edit` 仍在远端沙箱里执行）
- ~~把 `list` / `stat` / `read` 的**读路径**拆出来，加一个「挂载可用就走本地」的分支~~
  → **未采纳**：挂载完全不参与 `ctx.fs`。
- `watchRemote` 那个 `FS_IO_ERROR`（SFTP 没有 watch）可以直接换成真实 `fs.watch` —— 这是挂载白赚的能力

> ~~**设计决定 D2**：读走本地挂载，写仍走远端沙箱。~~
> **已被最终实现取代**：读和写都留在 SSH 上，挂载只服务本地消费方。见 §2 顶部的「实施后修正」。

### 1.3 上传中转 —— 可简化

`src/uploads.ts`（690 行）把聊天附件先 SFTP 传到 `~/.dsh-permission-remote/uploads/<digest>/<name>`，再用 `processPathFromHostPath` 把本机路径改写成远端路径。

**为什么存在**：附件落在本机临时目录，模型在远端读不到。
**挂载带来什么**：可以直接把附件写进挂载点里的一个目录，路径天然是「本机可读、远端可见」的同一个字符串。

**怎么改**：目标目录从「远端 home 下的 uploads」改为「工作区内的 `.dsh/uploads/`」或继续用远端 home（挂载只覆盖工作区，所以远端 home 仍需 SFTP）。**建议保持现状**——这条收益小、风险高（挂载只覆盖被挂的工作区路径）。列为「可不改」。

### 1.4 `lexicalPath` 的 snapshot carve-out —— 可删

`src/remote-fs.ts:1800` 里那段：

```
// A delivery snapshot is the one absolute path under a remote cwd that is
// real, on this computer. Everything below reads an absolute path as a path
// on the SSH host ...
if (isPresentCachePath(direct)) return direct
```

**为什么存在**：快照路径是远端 cwd 之下的第一个「真的是本机文件」的路径，不特判就会被 `resolveRemotePath` 翻译成一个远端占位路径。
**挂载带来什么**：**整个占位树都是本机文件**，carve-out 失去对象，整段可以删。这是本设计最干净的一处收益。

### 1.5 SFTP 元数据缓存与属性失效 —— 可删一半

`src/remote-fs.ts` 的 `meta.realpath` / `rememberRealpath` / `forgetHostAttrs` / `invalidateHost`，以及 `execute.ts` 里 `bash` 退出后主动 `forgetHostAttrs`（因为 bash 可能改了远端文件，缓存会旧）。

**为什么存在**：SFTP stat 慢，所以缓存；远端变化无法感知，所以手动失效。
**挂载带来什么**：真实 `stat` 由内核 + rclone 缓存负责，且可以 `fs.watch`。

**怎么改**：逐步退场。**但不要一次性删**——`remote-fs` 的写入路径（B 层）仍需要 `realpath` 来防符号链接逃逸。保留 `walkReal`，删掉「因为看不到变化所以手动失效」那一圈。

### 1.6 远端沙箱与写路径 —— 必须保留

`src/profile.ts`（bwrap/seatbelt profile）、`src/remote-write.ts`（原子写、锁、临时文件）、`remote-world.ts` 的 `sandbox.confine`。

**为什么存在**：会话 `bash` 和 `write` 在远端执行，必须受 Permissions 约束。
**挂载能替代吗**：**不能**。挂载是本机可写，绕过 bwrap。删掉它们等于把 `workspace-write` 档位的保证送给任何能写本机的人。

### 1.7 审批与主机指纹 —— 必须保留

`src/ssh-pool.ts` 的 `fingerprintMatches` / `hostVerifier`、`src/index.ts` 的审批卡片安装。

**挂载带来什么**：**新增一项风险**。见 §5。

---

> **实施后修正（最重要的一条）**：原设计里「读走本地挂载」（§1.2/§2 的 D2 前半）**被推翻**。
> 插件自己的 `read`/`stat`/`list`/`watch` 继续走 SFTP，挂载只服务**本地消费方**（左栏、`@`、第三方插件）。
> 理由是实测的：rclone 在 `--vfs-cache-mode writes` 下，别处改了文件会让读取报
> `unexpected EOF` → `Input/output error` 且永久不复原；即使是 `full` 模式也会先返回旧字节。
> 插件工具直接问远端才是永远新鲜的。这同时让 `MountGate` 和整条 `coversPath` 分支成为死代码，已删除。

## 2. 新架构：一个真实挂载，只影响本地消费方

> **实施后修正（全文最重要的一条）**：原设计让插件自己的读也走挂载（D2 前半），**已推翻**。
> 现在挂载**只服务本地消费方**，插件的文件工具一律保持走 SFTP。
> 理由是实测的：`--vfs-cache-mode writes` 下，别处改动文件会让读取报 `unexpected EOF` →
> `Input/output error`，且要重挂才恢复；`full` 模式则会先返回旧字节。插件直接问远端才永远新鲜。

```
                      ┌─────────────────────────────────┐
   会话 cwd ─────────►│ <remoteRoot>/<hostId>/<b64>     │
   （占位路径）        │      = FUSE 挂载点（真实远端）    │
                      └───────────┬─────────────────────┘
                                  │
              ┌───────────────────┴───────────────────┐
              │                                       │
   A: 本地消费方（读挂载）               B: 插件工具（走 SSH）
   左栏 / @ 补全 / Git 面板              read / write / stat / grep
   node:fs 或 ctx.fs 的本地默认实现      bash / run_code / 远端沙箱
   看到的是 rclone 的视图（有缓存）        永远是新鲜字节 + 过审批
```

两条通道读同一份远端文件，但**只有 B 参与权限与沙箱**。这一刀切得很干净：
挂载出问题（缓存旧、断线、rclone 崩）永远不会影响对话里的工具。

**新增一个服务：`MountManager`**（建议 `src/mount-manager.ts`）

```ts
interface MountManager {
  /** 这台主机的这个远端目录是否已挂载且可用。 */
  status(hostId: string, remotePath: string): 'mounted' | 'mounting' | 'absent' | 'failed'
  /** 确保挂载；占位目录不存在时创建。幂等。 */
  ensure(hostId: string, remotePath: string, signal?: AbortSignal): Promise<MountStatus>
  /** 卸载并清理。插件 unload 时调用。 */
  release(hostId: string, remotePath: string): Promise<void>
  /** 挂载点变化时通知（供设置页刷新状态）。 */
  onChange(listener: (record: MountRecord) => void): () => void
}
```

生命周期挂在**已有的** workspace 创建/删除路径上（`src/index.ts` 的 `createWorkspace` / `removeWorkspace`），不需要新的用户入口。

**关键实现约束**（都是实测得来的）：

1. **必须是空目录**。占位目录本来就是空的，但要先检查——rclone 拒绝非空目录。
2. **`--daemon` 会 fork**，子进程继承管道会让 `execFile` 永久阻塞。必须重定向到文件（已在 `remote-mount.py` 里踩过）。
3. **主机密钥必须 pin**。复用 `fingerprintMatches` 的两种写法（hex / base64），只有与配置里已信任的指纹完全一致才挂，否则拒绝。
4. **凭据不落盘**：从 DSH 凭据存储读，写进 0600 临时 rclone 配置，挂完删除。

---

## 3. 与现有模块的接缝：改哪些、怎么改

| 模块 | 改动 | 风险 |
| --- | --- | --- |
| **新增** `src/mount-manager.ts` | 上述 `MountManager`，封装 rclone 调用、状态机、指纹 pin、卸载 | 中：进程管理与生命周期 |
| `src/router.ts` | 删 `PRESENT_CACHE_DIR` / `presentCacheRoot(s)` / `isPresentCachePath`（1 处定义 + 4 处调用：`index.ts` 3 处、`remote-fs.ts` 1 处）；`routeUnderRoot` 保留（仍需要它把占位路径解码成 hostId + 远端路径） | 低 |
| `src/present-cache.ts` | 缩到约 80 行：只留临时文件 + TTL；`publish` 去掉内容寻址 | 低 |
| `src/execute.ts` | `stagePresentFiles` 分两支：挂载可用 → 直接用占位路径并 `lstat` 确认；否则走现有快照。删 `writePlaceholder` | 中：这是交付主路径 |
| `src/index.ts` | 删 `presentSnapshotRoundTrips` / `presentProbe`；`createWorkspace` / `removeWorkspace` 里调用 `MountManager`；`clearStagedPresentFiles` 简化 | 中 |
| `src/remote-fs.ts` | `list`/`stat`/`read` 加「挂载可用走本地」分支；`watchRemote` 换成真实 `fs.watch`。**`lexicalPath` 的 carve-out 保留**（见 §4 的推翻说明：降级路径仍需要它） | **高**：2269 行，B 层写入不能碰坏 |
| `src/config.ts` | 加 `mount: { enabled, cacheMode, dirCacheTime }`；**不改** `transferMaxBytes` 语义 | 低 |
| `src/profile.ts` / `remote-write.ts` / `ssh-pool.ts` | **不改** | — |
| `docs/` | 更新 `advanced.md` 的 present 章节、known limitations | 低 |

**改动顺序（每一步都可独立交付、可回滚）**：

1. **只加不改**：`MountManager` + 设置项，默认关闭。观察日志。
2. **读路径切换**：`remote-fs` 的读分支 + `watch` 换成真实 watch。此时 `present` 仍走快照。
3. **`present` 切换**：挂载可用时直接把占位路径交给上游 `present`（不再预复制）；仅在挂载不可用时退回快照。**这一步才开始删 `present-cache` 的内容寻址。**
4. **清理 carve-out**：删 `isPresentCachePath` 及其 4 处调用。
5. ~~删元数据缓存~~ → **保留**。挂载只覆盖被挂的那个子树，同主机其它工作区的属性缓存仍在用；按主机跳过 flush 会引入陈旧读到正确性缺陷。

第 3 步之后，`present` 的行为**与本地工作区完全一致**：交付一个路径，卡片打开时看到文件当前的内容。这不是选项，是回到上游契约。

**测试影响**（改之前先看清楚）：

| 文件 | 行数 | 受影响步骤 |
| --- | --- | --- |
| `tests/present-cache.spec.ts` | 508 | 第 3 步（内容寻址被删，这个 spec 大部分要重写或删） |
| `tests/present-e2e.spec.ts` | 528 | 第 3 步（主路径变了，断言要重定向） |
| `tests/present-unload.spec.ts` | 288 | 第 3 步 |
| `tests/execute.spec.ts` | — | 第 3、4 步 |

这也是我把「第 3 步」排在最后的实际原因：**它会动 1324 行测试**。第 1、2 步（挂载管理器 + 读路径）几乎不动测试，应该先做。

---

## 4. 迁移

- **已有会话**：`header.cwd` 不变（还是占位路径），挂载只是让那个路径有内容。**不需要迁移会话日志**，这是相比「换到镜像目录」方案的最大优势。
- **`remoteRoot` 变更**：现有 `changeRemoteRoot` + `migrate.ts` 已经会复制占位树并重注册。加一步：先 `release` 所有挂载，复制，再按需 `ensure`。
- **快照目录 `.deliverables`**：第 3 步后新交付不再写它，但旧卡片仍指向它。**保留 30 天 TTL 不动**，让旧卡片自然过期，不要主动删。
- **开关回退**：`mount.enabled = false` 后，读路径回到 SFTP，`present` 回到快照，占位路径回到空目录。功能等价于今天，只是少了左栏内容。

---

## 5. 新增的风险（必须一起设计）

挂载在本地造出一个**可写通道**，它不经过 bwrap。这打破了今天「`workspace-write` 的写入一定经过远端沙箱」的保证。

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| **沙箱旁路** | `read-only` 会话里，模型用 `bash` 写不了，但任何能写本机的进程可以直接写挂载点 | 挂载只读挂载（`--read-only`）当会话是 `read-only`；`workspace-write` 时保留可写 |
| ~~**`present` 卡片指向活文件**~~ | **不是风险。** 上游 `present` 的契约就是交付一个文件路径，卡片按路径打开，本来就是「当前内容」。快照的冻结是插件为绕过空目录加的一层，去掉它是**回归上游语义**，不是改变语义 | 无对策——去掉即可 |
| **断线后挂载僵死** | rclone 崩溃后路径仍报 `Transport endpoint is not connected` | **已实现自愈**：120 秒一次 `mountpoint` 探测（单次挂载尝试上限 60 秒，二者不重叠）；失效则 `fusermount -u` 清掉 stale 条目再重挂，最多 3 次后标记 `automatic remount gave up` 并停止，避免重挂风暴。实测 `kill -9` rclone 后 `status` 仍报 `mounted`（内存状态），一次 `reconcile` 即恢复且文件可读 |
| **重启不自动恢复** | FUSE 挂载不持久 | 已有 `remount-all.py`；插件加载时按 workspace 列表 `ensure` |
| **主机指纹绕过** | 用户手搓 rclone 配置可能不做校验 | 只允许插件自己管理挂载；文档明确不推荐手工挂 |

> **设计决定 D3（已定）**：`present` **不再预复制**。挂载可用时直接把占位路径交给上游工具，卡片打开时读的就是远端文件当前的内容——与本地工作区的行为完全一致。
>
> 这是**去掉一个不该有的补丁**，不是引入行为变化。插件没有理由、也没有契约依据去改变 `present` 的语义。
>
> 唯一保留的例外是**降级路径**：挂载不可用（未启用 / 断开 / 非 Linux 宿主）时，才退回现有的预复制快照——因为那时占位路径真的是空的。这一条会随 §7「不做的事」里「不支持 Windows」一起自然收窄。

---

## 6. 预期收益（量化）

| 项 | 现在 | 挂载后 |
| --- | --- | --- |
| `present-cache.ts` | 429 行 | ~80 行（只保留降级路径所需） |
| `remote-fs.ts` 的 `lexicalPath` carve-out | 12 行 + 4 处守卫 | 0 |
| `@` 补全 / 左栏 | 空 | 真实内容 |
| 第三方插件（git 面板） | 不可用 | 可用（已实测） |
| `fs.watch` | `FS_IO_ERROR` | 可用 |
| `forgetHostAttrs` 手动失效 | 每次 bash 后 | 保留（降级路径仍需要） |
| 会话日志迁移 | — | **不需要**（最大收益） |

---

## 7. 不做的事

- **不**用「本地镜像 + 三方同步」替代挂载（那是 dsh-remote 的方案，会失去实时性，且要处理冲突）。
- **不**删远端沙箱与写路径（§1.6）。
- **不**把 `present` 的快照「冻结」当成既有语义去保留（§5 D3）。
- **不**支持 Windows 宿主机（没有 `/dev/fuse`）。
- **不**在 macOS 上承诺（需 macFUSE，未验证）。

---

## 8. 验收标准

1. 挂载开启后，`git status` / `git diff <file>` / `git log` 在远端工作区可用（含 diff **内容**，这是纯路由做不到的）。
2. 会话 `write` 在 `read-only` 档位仍被拒绝（沙箱没被挂载旁路）。
3. 拔网线后 180 秒内（120 秒巡检 + 60 秒单次超时），挂载状态变为 `failed`，文件工具回退到 SFTP 且不挂起。实测：子进程超时后即判失败，未出现挂起。
4. 重启 DSH 后，已注册工作区自动 `ensure` 挂载。
5. `mount.enabled = false` 时，行为与当前版本逐项等价（现有测试全绿）。
6. `remoteRoot` 迁移后，旧挂载已释放、新挂载已建立、旧快照仍可打开。
