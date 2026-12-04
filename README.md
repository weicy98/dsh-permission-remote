# dsh-permission-remote

把一台 Linux 或 macOS 机器上的目录做成 DeepSeek Harness（DSH）工作区。标准会话里的 `bash`、`read`、`write`、`edit`、`read_image`、`glob`、`grep` 在那台机器上执行；启用可选工具时，`apply_patch`、`str_replace_editor` 也在那台机器上执行。只读、工作区可写、完全放开和单次放宽，仍用当前会话的 Permissions 与审批卡片。

[English](#english) · [详细说明](docs/advanced.md)

## 安装

前置：DSH `>=0.2.2-rc.1 <0.3.0`、`web` profile、Node `>= 22.5`。仓库：[weicy98/dsh-permission-remote](https://github.com/weicy98/dsh-permission-remote)。

```sh
# 从 GitHub
dsh plugin --profile web add github:weicy98/dsh-permission-remote

# 或从 npm
dsh plugin --profile web add dsh-permission-remote

# 或本机目录
dsh plugin --profile web add /绝对路径/dsh-permission-remote
```

**首次安装要点一次「Allow these scripts and retry」。** 插件依赖 `ssh2`，而它的 `install.js` 是包管理器必须询问的那类安装脚本。这个脚本只尝试编译一个**可选**的原生加密加速模块，编译不出来也会以 `0` 退出，没有 C++ 工具链的机器照样用纯 JS / WASM 路径正常连接；批准是安全的，并且会记进 profile 的 `pnpm-workspace.yaml`，之后升级不再询问。这跟 `oracledb` 的安装脚本是同一套流程，不是在编译什么必需的东西。

装完重启 `dsh web` 并硬刷新页面。设置里会出现 **SSH 主机**，左侧栏上方也会多一个 **SSH 主机** 图标，两个入口是同一份界面和配置。

![SSH hosts](docs/images/ssh-hosts.png)

## 快速开始

1. **添加主机。** 设置 → SSH 主机，或左侧栏的 **SSH 主机** 图标。填写地址、端口、用户，以及私钥路径或口令。口令和私钥口令只写入 DSH 凭据存储；私钥只记录本机路径。已保存的主机可以点 **编辑** 改地址、端口、用户、认证方式和运维策略；改地址或端口会清掉旧指纹，需要重新测试并信任。
2. **测试并信任。** 第一次连接会显示主机指纹；确认并信任后，插件用只读沙箱 profile 真跑一次 `true`。
3. **准备远端依赖。** `glob` / `grep` 需要 `rg`，连接时会自动上传对应架构的二进制，主机行也有「安装 ripgrep」按钮。Linux 上受限命令需要 bubblewrap，主机行可代为安装（`sudo -n`），也提供可复制的发行版命令；macOS 使用系统自带的 `sandbox-exec`。安装与下载源细节见[详细说明](docs/advanced.md#远端依赖安装)。
4. **创建工作区。** 点主机的「浏览目录」，选中远端目录后「把当前目录做成工作区」。目录选择器的筛选、路径补全和键盘说明见[详细说明](docs/advanced.md#目录选择器)。
5. **打开会话。** 从侧栏打开新工作区即可。对话里的读写、搜索和命令都发生在远端；右侧文件树列出远端目录。左侧文件列表和 `@` 补全默认仍扫本机占位目录——要在那边也看到远端内容，开启下面「真实挂载」。

## 主机设置

每台主机的设置都在卡片上的**编辑对话框**里。某项偏离默认值时，卡片会显示一个标签，点标签直接打开对话框。

### 远程调用审批（默认「每次询问」）

控制其他工作区的会话用 `ssh_exec` / `ssh_write` / `ssh_upload` / `ssh_download` / `ssh_copy` 操作这台主机时放不放行：

| 选项 | 行为 |
|---|---|
| 每次询问 | 执行命令、写文件和传文件各要一次 `danger-full-access` 审批（默认） |
| 不再询问 | 直接执行，不弹卡。卡片上显示琥珀色标签「远程调用免审批」 |
| 禁止调用 | 这台主机拒绝所有远程命令和写入。卡片上显示灰色标签「远程调用已禁止」 |

读取远端文件（`ssh_read`）不受这个设置影响。下载算写入：它会在运行 DSH 的机器上落盘，所以和其它写入一起走这道闸门，而不是随读取放行。

### 环境变量来源（默认「SSH 登录环境」）

远端工作区里的 `bash` 用哪一套环境变量：

| 选项 | 行为 |
|---|---|
| SSH 登录环境 | 沿用 SSH 登录时拿到的变量，通常只有 `/etc/environment` 里那几个（默认） |
| 读取 bash 启动脚本 | 捕获一次启动文件导出的变量，写到远端 `~/.dsh-permission-remote/login-env.sh` 再 source。卡片上显示「重新读取环境」按钮 |

会读 `/etc/profile`、`~/.bash_profile` / `~/.bash_login` / `~/.profile`、`/etc/bash.bashrc`、`~/.bashrc`，丢弃输出，最多 10 秒；超时或失败时沿用 SSH 环境，不反复重试。`PWD`、`OLDPWD`、`SHLVL` 不缓存，`~/.zshrc` 不读，别名和函数不保留。`ssh_exec` 固定用 `bash -lc`，不受这个设置影响。缓存与重读细节见[详细说明](docs/advanced.md#环境变量来源)。

### 远端根目录与配置备份

「远端根目录」是本地存放所有远端工作区占位目录的位置，默认 `~/.dsh/remote`，可用 `DSH_SSH_REMOTE_ROOT` 覆盖。改目录请用「保存并迁移」：目标为空时整棵复制，已有内容时合并并可选择保留目标或覆盖；工作区里的会话会一并重注册。迁移细节、旧版本受损会话的手工恢复步骤见[详细说明](docs/advanced.md#迁移与恢复)。

「主机配置备份」可导出/导入主机列表（不含口令和私钥口令）。「导入并合并」只更新文件里真正出现的字段；地址变化会清掉旧口令和旧指纹。导入后请重新测试连接、按需重填口令。

## 真实挂载

默认关闭。开启后插件用 `rclone` 把远端工作区经 SFTP 以 FUSE 方式挂到本地占位目录上，占位路径于是成为**真实的远端目录**：

- 左侧文件列表、`@` 补全直接读到远端内容，不需要为它们单独接线；
- 依赖本地路径的第三方插件（Git 面板等）能正常工作，包括看 diff **内容**；
- `present` 交付一个文件时不再复制字节，卡片打开看到的是该文件**当前**的内容，与本地工作区一致；
- 目录可被 `fs.watch` 监听，侧栏不再需要手动刷新。

**前置条件全部在宿主机上**（运行 DSH 的那台机器），远端 SSH 主机不需要装任何东西：

| 条件 | 说明 |
|---|---|
| `/dev/fuse` | 内核设备节点。容器里需要 `--device /dev/fuse --cap-add SYS_ADMIN` |
| `fusermount3` | 非特权卸载工具；Debian/Ubuntu 在 `fuse3` 包里，macOS 用 macFUSE |
| `rclone` ≥ 1.60 | 见下面三种装法 |

`rclone` 是**宿主机的一份二进制**，装一次对这台 DSH 的所有 SSH 主机生效；它会被放到
`<DSH_HOME>/cache/rclone/<平台>/rclone`，不污染系统 PATH，也不需要 sudo。

设置页的状态行在**打开对话框时就探测**（不必先开启开关），三行分别报告 `/dev/fuse`、
`fusermount3` 和 `rclone`，缺失时直接显示「安装 rclone」按钮和分平台命令。

三种装法，按需选：

1. **点「安装 rclone」**（推荐）：从 `downloads.rclone.org` 取当前版本，比对官方
   `SHA256SUMS`，校验通过才写入。校验失败或版本文件读不到都会**拒绝安装**，不会装进来路不明的二进制。
   慢速链路可能要几分钟（32 MiB，实测某网络下约 7 分钟）。
2. **包管理器**：页面列出 Debian/Ubuntu、Fedora/RHEL、Arch、macOS 的现成命令。
3. **`DSH_RCLONE=/绝对路径/rclone`**：启动 `dsh` 前设置，直接用它，跳过探测顺序。

「安装 rclone」走固定 HTTPS 源，校验该发行版公布的 `SHA256SUMS`，**校验不通过就拒绝安装**；它从不在插件加载或探测时自动下载。

设置页另有两项：

- **只读档位下只读挂载**（默认开）：会话是 `read-only` 时挂载也挂成只读，避免挂载变成绕过远端沙箱的本地写入通道。
- **目录缓存（秒，默认 3）**：rclone 复用一次目录列表的时长。实测这就是「远端新建的文件多久出现在本地列表里」（3 秒约 3 秒可见）。降低它不会让列举变慢——每次列举本来就要走一趟 SFTP，缓存只决定已经存在的条目何时可见。SFTP 没有变更通知，所以没有提前失效，只能等它过期。

**边界：插件自己的工具一律走远端，不因挂载而改道。**

挂载只解决「本地也能看到远端内容」，不改变对话里工具的执行位置：

| 谁 | 走哪 |
|---|---|
| 对话里的 `bash`、`read`、`write`、`edit`、`grep`、`glob`、`run_code` | **SSH + 远端沙箱**（与未挂载时完全相同） |
| 左侧文件列表、`@` 补全、第三方插件（如 Git 面板）的本地读取 | 挂载点 |
| `present` 交付 | 仍用远端 `stat` 校验，只是把**路径**交给卡片 |

这是刻意的取舍：挂载是 rclone 的一层缓存，读它可能拿到过期的大小，甚至在别处改了文件后报 `Input/output error`；而插件工具直接问远端，永远是新鲜字节，写入也仍然过沙箱与审批。
- 挂载点必须是空目录。占位目录本来就是空的；里面有东西时插件会报告原因而不是强挂。
- 主机密钥按「设置里已信任的那条指纹」固定；指纹不匹配就拒绝挂载，不做首次自动信任。
- 重启后 FUSE 挂载不会自己恢复，插件加载时会按已注册的工作区重新建立。
- 只在 Linux（含 WSL2）上验证；Windows 宿主没有 `/dev/fuse`，macOS 未验证。

## 权限

| 档位 | 文件写入 | bash |
|---|---|---|
| `read-only` | 拒绝 | 有可用 runner 时在约束下执行；没有则 `SANDBOX_UNAVAILABLE`，命令不跑 |
| `workspace-write` | 只允许打开时的工作区根和远端临时目录 | 同上。可写根不跟着 `cd` 变 |
| `danger-full-access` | 按远端登录用户执行 | 不包壳 |

模型带 `sandbox_permissions` 和一句话理由重试时，仍走现有审批。批准只放宽这一次调用。`workspace-write` 的文件写入在远端沙箱进程里完成：内容先进入同目录的临时文件，再 `mv -f` 换成目标文件；中途断开留下的是临时文件，原来的内容还在。

## 远端 run_code（PTC）

远端工作区里的 `run_code` / `workflow` 会在 SSH 主机上执行，使用的是宿主机安装的同版本官方 `@deepseek-ai/dsh-ptc-runtime-node` worker（`process.js`），不是插件自研的运行器。

- 程序里的 `process.env` 与本地 PTC 一样为空；相对路径和 `process.cwd()` 都在远端工作区。
- 支持 per-call `function-body`、`persistent-in-memory` 的 REPL，以及 `vm-script`（`scriptPersistence` 开启时保留状态）；保留状态按 state owner 留在 SSH 主机进程内。
- DSH 0.2.3 起 `persistent-in-memory` 默认开启 `replScoped`，运行时报告的 `programFormat` 变成 `scoped-repl`；插件按上游的完整枚举判定，所以远端 `run_code` 在新版默认配置下照常可用。程序写法相应改为「最后一条表达式即完成值、不写顶层 `return`、用 `await import(...)` 而非 `require`」。
- 远端需要 Node.js 22+（DSH 0.2.2-rc.2 及 0.2.3 的 worker 用到 `node:module` 的 `registerHooks`，该主机需要 **22.15+（或 23.5+、24+）**；下限由上传的 worker 字节推导，太旧会在 `run_code` 里直接报出来）。插件把官方 worker 按 hash 上传到 `~/.dsh-permission-remote/ptc/<hash>/`，不因升级而重复上传。
- 远端 SSH 需要允许 streamlocal 转发；不支持时回退 loopback TCP，两者都不可用会给出明确错误。
- 上游 worker 契约和升级流程见 [docs/upstream-ptc-worker.md](docs/upstream-ptc-worker.md)。

## 远程运维

普通工作区（目录在你这台电脑上）也可以让模型操作一台已配置的 SSH 主机。可用工具：`ssh_hosts`、`ssh_exec`、`ssh_read`、`ssh_write`、`ssh_upload`、`ssh_download`、`ssh_copy`、`ssh_workspace`。

| 工具 | 作用 |
|---|---|
| `ssh_hosts` | 列出主机 id、名称、地址、用户、运维策略和指纹是否已信任 |
| `ssh_exec` | 在那台机器上执行 `bash -lc`，可选绝对路径 `workdir` 和 `timeoutMs` |
| `ssh_read` | 读取远端文件，1 MiB 上限，按行分页；支持 `~/` |
| `ssh_write` | 临时文件加 `mv -f` 原子替换远端文件，保留权限位 |
| `ssh_upload` | 把一个本机文件传到远端，原子替换 |
| `ssh_download` | 把远端一个文件取回本机，原子替换并置为 `0600` |
| `ssh_copy` | 在远端两台主机之间（可同一台）直接复制一个文件，字节不经过运行 DSH 的这台机器 |
| `ssh_workspace` | 给已有主机、以某个远端目录创建工作区 |

每台主机在设置里有**远程运维**策略：

| 策略 | 读取 `ssh_read`（以及 `ssh_copy` 的源端） | 命令、写入、上传、下载、跨主机复制、添加工作区 |
|---|---|---|
| 询问（默认） | 允许 | 只在本会话是 `danger-full-access` 时直接执行；否则第一次被拒，带理由重试后弹一次审批 |
| 信任 | 允许 | 直接执行，不弹审批 |
| 禁止 | 拒绝 | 拒绝 |

要点：

- 运维工具不受远端工作区沙箱约束，目标通常是本机工作区之外的机器。
- **信任一台主机也意味着信任它能拿到会话让它上传的本机文件**；「信任」下下载/上传不再看当前会话档位，但超过单次传输上限仍会弹一次「大文件传输」审批。
- 上传、下载都只处理单个文件，不递归、不续传；符号链接、FIFO、设备一律拒绝（符号链接的拒绝是**检查时刻**的保证：SFTP v3 没有 `O_NOFOLLOW`）。
- 单次上限默认 1 GiB、默认不设超时，可在设置页改；旧版本已经保存过 32 MiB / 120 秒的安装会继续沿用已保存值，需要手动改。超过设置页单次上限（默认 1 GiB）的 `ssh_upload` / `ssh_download` / `ssh_copy` 会先弹一次「大文件传输」审批，批准后仅本次不设字节上限，不改设置；字节填 `0` 表示不设字节上限。上传和跨主机复制按约 1 MiB 的字节预算保持在途；下载按服务器读包大小排一个在途窗口（Nagle 已关闭，32 MiB 文件实测约 100 MiB/s）。设了正数超时时，到点报 `TimeoutError` 并写明毫秒数；即使超时填 `0`，`mkdir` / `mv` 控制命令仍有固定 30 秒上限。超时可能仍完成落盘，失败可能留下同目录临时文件。
- **`ssh_copy` 是远端工作区里搬运文件的唯一直接方式。** 那里的会话没有「运行 DSH 的这台机器」上可用的文件路径：`ssh_upload` / `ssh_download` 的 `local_path` 一律指这台机器，占位路径（`~/.dsh/remote/...`）在本机只是空目录骨架，传进去会在审批之前就被拒绝并提示改用 `ssh_copy`。源端按 `ssh_read` 放行（`deny` 和未信任拒绝、不需要额外审批），目标端按写入审批。同一条文件复制到它自己、以及两端任一端是 `/` 都会被拒绝。
- 跨主机复制同时占用源、目标各一条连接（和远端命令、文件传输共用连接池，`maxConnections` 默认 4，目前只在插件配置里可改）；因此跨主机复制要求 `maxConnections` 至少为 2，同主机复制只占一条。一条连接只有在关闭时才还槽，而复制期间第一条连接不可能关闭，所以 `ssh_copy` 会先按「源/目标是否已在池里」算出还需要几条新连接，空闲槽不够就直接报「连接槽不足」，不会卡在排队里等一个永远不会释放的槽；这一步在审批卡之前，连目标腿之前还会再查一次。其它运维调用仍按原来的方式排队：调用带自己的超时时，这份预算是整次调用共享的（排队、建连、开通道和命令都从同一个截止时间里扣），超时按阶段返回「没有空闲连接槽」或「建连未就绪」，并把排队位置让给下一个调用者（不会波及同主机上已经在用的连接）；超时填 `0` 表示该调用自己不设期限，由连接池 60 秒兜底上限结束等待。
- `ssh_exec` 用 `bash -lc`，`sudo` 只能免密（`sudo -n`）；只支持直连 Linux/macOS，不支持跳板机和 Windows 远端。

传输上限、超时、符号链接与 `ssh_workspace` 的细节见[详细说明](docs/advanced.md#传输工具细节)。

## 侧栏终端

远端工作区里的侧栏终端连的是那台服务器，不是本机：标签名带主机名（`lo · zsh`），shell 列表来自远端。

- 侧栏终端是远端登录用户自己的 shell，**不套 bubblewrap**，也不按按键走 Agent 审批；闸门只有主机指纹已信任。要按权限档位跑命令，用对话里的 `bash`。
- 每个标签一条 SSH 通道，和文件传输、远端命令共用连接（OpenSSH 默认 `MaxSessions 10`）。
- 已打开的终端不跟随后续 `working_directory`；断线即结束，不自动重连。
- 模型侧的 `terminal_open` 在远端打开持久 shell：cwd 先改写成这台主机的占位路径，再交给官方工具。`terminal_send` / `terminal_read` / `terminal_list` 仍操作已经打开的会话。非 `danger-full-access` 时 argv 是官方 `confine` 产出的 `bwrap` 或 `sandbox-exec`。前台进程组按主机共用一条探测通道，请求级取消不会拆掉其他会话（被放弃的命令跑完之前，同主机的下一次查询排在它后面，最长 5 秒）；超时会重建该主机的探测通道；capturePid 和信号投递走一次性 exec；`inspectForeground` 读不到正数进程组时返回空并退回提示符/静默；`signalForeground` 在 pid 文件有效而 tpgid 非正数时改打记录 pid，探测整体失败时回退到缓存的远端 pid，不再抛错拆会话。`inputWaiting` 固定为 false，所以精确的 stdin 等待不会成立，REPL/密码提示通常只能靠提示符证据或约 3 秒静默判定，最坏到 30 秒超时。前台组已经退出、信号没有打中时，会话保持打开。关闭时会清掉还能归到这棵进程树上的子进程。

## 已知限制

- **只有对话里的工具在远端**（未开启真实挂载时）。左侧文件列表和 `@` 补全扫本机占位目录；右侧文件树列出远端，自动刷新不可用。开启「真实挂载」后，占位目录本身就是远端目录，这些限制随之消失，并额外获得一个本地可监听的目录（`fs.watch` 可用）。远端 `bash` 结束后属性缓存会清掉；侧栏、运维工具和运行代码改过的文件，手动刷新后属性仍可能滞后约 5 秒。用户上传的非图片文件会先复制到远端 `~/.dsh-permission-remote/uploads/`，单文件大小和超时跟着设置页的「单次传输上限」和「单次传输超时」；默认 1 GiB、默认不设超时。字节填 `0` 表示不设字节上限。复制分段进行，按约 1 MiB 的字节预算保持在途。超过上限的对话附件会记一条警告并被跳过，这一轮对话继续，该附件不会变成远端路径（对话上传没有审批环节）。
- **`present` 可用。** 快照目录能打开时，插件把远端文件分段复制到本机的内容寻址快照（`<占位根>/.deliverables/<sha256>/<文件名>`），再用快照路径调用官方 `present`。快照目录打不开时退回整段缓冲，单文件仍不超过 256 MiB。卡片和预览拿到的是本机副本；远端原文件不动，快照只读、不可变，改过内容再交付不会顶掉旧卡片。上限跟随设置页的单次传输上限，另有 256 MiB 快照硬顶；任一文件失败整次拒绝。卸载不删已交付的快照；快照按 30 天过期，全部快照合计上限 1 GiB。细节见[详细说明](docs/advanced.md#交付文件present)。
- **文件工具已经是官方 `dsh-tool-fs` 的工具层。** `read`、`write`、`edit`、`read_image`、`apply_patch` 的 schema、校验和审批由 DSH 提供；插件只实现远端 `ctx.fs` 的 `writeText`/`editText`/`patchText` 等后端方法，不会把文件写到本机 placeholder。
- **可选的 `apply_patch` / `str_replace_editor`。** 由组合配置决定是否提供：`apply_patch` 在 DSH 0.2.3 起默认跟随 `edit`（`applyPatch ?? edit`），所以开着 `edit` 的预设现在默认就有它，写 `applyPatch: false` 可关；`str_replace_editor` 仍是独立包，挂载才有。启用后在远端执行，遵守同一套 Permissions、审批和沙箱，整补丁先预检、失败不回滚。细节见[详细说明](docs/advanced.md#可选的-apply_patch--str_replace_editor)。
- **DSH 跑在 Windows 上时**，远端工作区只暴露远端 `bash`；`pwsh`、`powershell`、`cmd` 会被工具过滤和守卫挡住。`minimal` 这类完整 persona 不会被改写。
- **项目说明文件**：会话读取 `AGENTS.md` / `CLAUDE.md` 及其 `.local` 时走文件系统接口，占位路径读到远端那份；`$DSH_HOME` 下的全局文件仍是本机。
- **「运行代码」在远端工作区里跑在 SSH 主机上。** 它使用宿主同版本官方 PTC worker；`process.env` 为空，支持 per-call、persistent-in-memory、scoped-repl 和 vm-script（scriptPersistence）。
- 只支持直连的 Linux 或 macOS；不支持跳板机和 Windows 远端。网络中断时正在进行的操作会失败，已写入远端的文件不会回滚。

## 开发

```sh
npm install
npm test
npm run test:ci   # 官方工具探针缺失时直接失败，CI 用这个
npm run typecheck
npm run build
```

`lib/` 是安装入口，改完源码必须重新构建——`npm test` 会先跑 `check:lib`，把 `lib/` 与当前 `src/` 的构建结果逐字节比较，过期或缺失就直接失败，而不是拿旧产物把用例跑绿。

`npm test` 和 `npm run test:ci` 都包了一层 `test-gate.mjs`：只要有任何用例被跳过、用例数为 0、或没跑出汇总，就以非 0 退出，因为跳过等于没证明。跳过只有三种来源——本机没有官方 DSH 工具包、没有 `bash`、没有 `rg`，失败信息会点名装什么。想看不带门禁的原始输出用 `npm run test:raw`。`npm run test:ci` 额外设 `DSH_REQUIRE_OFFICIAL_TOOLS=1`，让缺包变成带说明的失败而不是跳过。

集成用例（`official-tools` / `remote-bash` / `remote-search` / `present-e2e` / 终端契约）要对着**真实的 DSH 安装**跑。它们统一通过 `tests/helpers/official-anchor.ts` 定位 DSH，位置来自 `DSH_INSTALL_ROOT`，或从运行中的进程向上找。本机是全局安装时不用设；装成普通依赖（或跑在 CI 里）就要设：

```sh
DSH_INSTALL_ROOT=/path/to/node_modules/@deepseek-ai/dsh npm run test:ci
```

### 发布

推一个 `v*` tag 就会走 [.github/workflows/release.yml](.github/workflows/release.yml) 自动发布到 npm，不需要手动 `npm publish`，也不需要把 npm token 存进仓库（用的是 npm Trusted Publishing / OIDC）：

```sh
npm version patch --no-git-tag-version   # 只改 package.json，自己提交
git commit -am "发布 0.22.2"
git tag v0.22.2 && git push --tags
```

工作流在发布前依次跑：`npm ci` → 装一份 DSH 供集成用例使用 → 重新构建并校验 `lib/` 与源码一致 → `typecheck` → `test:ci`（零 skip）→ 校验 tag 与 `package.json` 一致 → 从 tarball 装一遍确认能加载 → `npm publish --provenance`。任何一步不过就不发。

`lib/` 由本机构建后提交，CI 只校验不重建——`check:lib` 保证提交进去的产物就是当前源码的产物。

首次发布前，包所有者要在 npm 上登记这个工作流为可信发布者：

```sh
npm trust github dsh-permission-remote \
  --repo weicy98/dsh-permission-remote \
  --file release.yml --allow-publish
```

## English

SSH remote workspaces for the DSH web GUI. On a workspace created from **Settings → SSH hosts**, the standard tools `bash`, `read`, `write`, `edit`, `read_image`, `glob`, and `grep` run on that Linux or macOS host; when enabled, the optional `apply_patch` and `str_replace_editor` tools run there too. The session keeps its existing Permissions selector and approval card.

[Detailed notes (Chinese)](docs/advanced.md)

### Install

Requires DSH `>=0.2.2-rc.1 <0.3.0`, the `web` profile, and Node `>= 22.5`. Source: [weicy98/dsh-permission-remote](https://github.com/weicy98/dsh-permission-remote).

```sh
dsh plugin --profile web add github:weicy98/dsh-permission-remote   # GitHub
dsh plugin --profile web add dsh-permission-remote                  # npm
dsh plugin --profile web add /absolute/path/to/dsh-permission-remote # local
```

**First install asks once: "Allow these scripts and retry".** The plugin depends on `ssh2`, whose `install.js` is the kind of install script a package manager must ask about. That script only tries to compile an **optional** native crypto accelerator and exits `0` even when the compile fails — a machine with no C++ toolchain still connects over the pure-JS and WASM paths. Approving it is safe, and the approval is persisted in the profile's `pnpm-workspace.yaml` so upgrades do not ask again. It is the same flow `oracledb` uses, and nothing required is being compiled.

Restart `dsh web` and hard-refresh. **SSH hosts** appears in Settings and as a sidebar icon — one UI over one configuration.

### Quick start

1. **Add a host.** Address, port, user, and a private-key path or password. Secrets go to the DSH credential store; a key is referenced by local path.
2. **Test and trust.** Confirm the host fingerprint; the plugin then runs `true` once under a read-only sandbox profile.
3. **Remote dependencies.** `glob` / `grep` need `rg` (uploaded automatically, or install it from the host row). On Linux, confined commands need bubblewrap — installable from the host row with `sudo -n`. macOS uses `sandbox-exec`.
4. **Create a workspace.** **Browse** a remote directory, then **Create workspace**. Picker details: [detailed notes](docs/advanced.md#目录选择器).
5. **Open the session.** File tools and `bash` run on the remote host; the left file list and `@` completion still walk the local placeholder tree.

### Per-host settings

Both settings live in the host's **edit dialog**; the card shows a label when one leaves its default.

**Remote call approval** (default: ask each time) — for `ssh_exec` / `ssh_write` / `ssh_upload` / `ssh_download` / `ssh_copy` from a session in another workspace:

| Option | Behaviour |
|---|---|
| Ask each time | One `danger-full-access` approval per command, write, or transfer (default) |
| Do not ask | Runs directly; amber label |
| Block calls | Refuses every remote command and write; grey label |

`ssh_read` needs no approval unless the host is set to Block calls, which refuses reads too. A download counts as a write because it lands on the machine running DSH.

**Environment source** (default: SSH login environment) — which variables a remote `bash` runs with:

| Option | Behaviour |
|---|---|
| SSH login environment | Keeps what SSH logged in with (default) |
| Read bash startup files | Captures exported variables once, writes `~/.dsh-permission-remote/login-env.sh`, and sources that file; the card offers **Re-read environment** |

Reads `/etc/profile`, the first of `~/.bash_profile` / `~/.bash_login` / `~/.profile`, then `/etc/bash.bashrc` and `~/.bashrc`, discarding output, capped at 10 s. `PWD` / `OLDPWD` / `SHLVL` are not cached, `~/.zshrc` is not read, aliases and functions are not kept. `ssh_exec` stays `bash -lc`. Details: [detailed notes](docs/advanced.md#环境变量来源).

**Remote root directory** (default `~/.dsh/remote`, overridable with `DSH_SSH_REMOTE_ROOT`) is where placeholders live. Use **Save and migrate** to move it; sessions are re-registered and the old tree is kept. **Host configuration backup** exports/imports the host list without passwords or key passphrases; **Import and merge** only applies fields the file actually contains. Migration and recovery: [detailed notes](docs/advanced.md#迁移与恢复).

### Permissions

| Mode | File writes | bash |
|---|---|---|
| `read-only` | refused | runs under the available runner; `SANDBOX_UNAVAILABLE` without one |
| `workspace-write` | only the workspace root captured at open time plus remote temp dirs | same; the writable root does not follow `cd` |
| `danger-full-access` | runs as the remote login user | no sandbox wrapper |

A model retry carrying `sandbox_permissions` plus a justification still goes through the normal approval and widens only that call.

### Remote run_code (PTC)

In a remote workspace, `run_code` / `workflow` executes on the SSH host using the host's exact official `@deepseek-ai/dsh-ptc-runtime-node` worker (`process.js`), not a plugin-authored runner.

- Program `process.env` is empty, exactly like local PTC; relative paths and `process.cwd()` are on the remote workspace.
- Per-call `function-body`, `persistent-in-memory` REPL, and `vm-script` with `scriptPersistence` are supported; retained state stays in the SSH host process keyed by state owner.
- The remote host needs Node.js 22+ (the DSH 0.2.2-rc.2 and 0.2.3 workers import `registerHooks` from `node:module`, so that host needs **22.15+ (or 23.5+, 24+)**; the floor is derived from the uploaded worker bytes and an older Node is reported by `run_code`). The plugin uploads the official worker by hash to `~/.dsh-permission-remote/ptc/<hash>/` and reuses it across runs.
- The SSH server must allow streamlocal forwarding; otherwise the plugin falls back to loopback TCP and reports a clear error if both fail.
- Upstream contract and upgrade steps: [docs/upstream-ptc-worker.md](docs/upstream-ptc-worker.md). The same runbook is offered to the agent as the `upstream-ptc-upgrade` skill, and `npm run upgrade:ptc` runs the probe, offline, and (with `--live`) real-host gates before recording anything.

### Remote ops

An ordinary local workspace can operate a configured SSH host with `ssh_hosts`, `ssh_exec`, `ssh_read`, `ssh_write`, `ssh_upload`, `ssh_download`, `ssh_copy`, and `ssh_workspace`. Each host has an ops policy:

| Policy | `ssh_read` (and a copy's source side) | Command, write, upload, download, cross-host copy, workspace registration |
|---|---|---|
| Ask (default) | allowed | only a `danger-full-access` session runs directly; otherwise denied once, then one approval on retry with a justification |
| Trust | allowed | runs without a prompt |
| Deny | denied | denied |

Ops calls are not wrapped in the remote workspace sandbox — the target is usually outside the local workspace. Trusting a host also trusts it with local files a session uploads. Transfers are single files, no recursion or resume; symlinks, FIFOs, and devices are refused (a symlink is refused at check time; SFTP v3 has no `O_NOFOLLOW`). Ceiling 1 GiB and no deadline by default; installations that saved the old 32 MiB / 120 s values keep them until changed in Settings. A transfer above the ceiling asks for one one-time large-transfer approval; approval lifts the byte ceiling for that call only, without changing the setting. A byte ceiling of `0` means no ceiling. Uploads and cross-host copies keep about 1 MiB of bytes in flight; downloads still read one chunk at a time. A positive timeout reports `TimeoutError` with the millisecond count; `0` means no deadline.

**`ssh_copy` moves one file between two SSH hosts.** It is the direct way to move a file out of a remote workspace: that session has no usable path on the machine running DSH, so `ssh_upload` / `ssh_download` cannot serve it — their `local_path` always names the machine running DSH, and a placeholder path is refused before the approval prompt with a pointer at `ssh_copy`. A copy's source side follows `ssh_read` (a `deny` or untrusted source is refused, no approval), its target side follows `ssh_write`. Copying a file onto itself, and `/` on either end, are refused. A cross-host copy holds one connection to each host at the same time (the pool's `maxConnections`, default 4, currently set only in the plugin config), so it requires `maxConnections` of at least 2; a same-host copy uses one. A slot is returned only when its connection closes, and the first connection cannot close while the copy is streaming, so `ssh_copy` first counts how many *new* connections it needs (hosts already in the pool need none) and fails fast with "connection slots" when too few are free — before the approval card, and again before the target leg. Other ops calls still queue as before: a configured timeout releases that caller while the queue position is handed to the next one instead of failing the host's other channels, and with timeout `0` it waits until a connection frees or the call is cancelled. Details: [detailed notes](docs/advanced.md#传输工具细节).

### Sidebar terminal

The right sidebar's terminal on a remote workspace connects to that host: the shell menu lists the remote shells and each tab is named after the server.

- It is the remote login user's own shell, **not** wrapped in bubblewrap and not gated per keystroke; only a trusted fingerprint is required. Use `bash` for permission-mode-aware commands.
- One SSH channel per tab on the host's shared connection (OpenSSH `MaxSessions 10`).
- Open terminals do not follow `working_directory`; a dropped connection ends the terminal.
- `terminal_open` on a remote workspace opens a persistent shell there. Its cwd is rewritten to this host's placeholder before the official tool runs. `terminal_send` / `terminal_read` / `terminal_list` still operate on sessions that are already open. Outside `danger-full-access` the argv is the official `confine` result (`bwrap` or `sandbox-exec`). Foreground checks share one probe channel per host, with per-request cancellation isolation (a cancelled probe is drained before the next one, so a query on the same host can wait behind it for up to 5 s); capturePid and signal delivery use one-shot execs. `inspectForeground` returns empty when it cannot see a positive process group; `signalForeground` falls back to the recorded pid when the pid file is valid but tpgid is non-positive, and to the cached remote pid when the probe itself fails instead of tearing down the session. Because `inputWaiting` is always false, an exact stdin wait never settles; REPL/password prompts rely on prompt evidence or about 3 s of silence, up to the 30 s timeout. A signal that misses, because that group has already exited, leaves the session open. Closing the session also signals the descendants still visible on that process tree.

### Known limitations

- **Only conversation tools run remotely.** The left file list and `@` completion still use the local placeholder tree; the right file tree lists the remote directory but cannot auto-refresh. A remote `bash` drops the attribute cache when it exits; files changed from the sidebar, ops tools, or Run Code can still lag ~5 s on manual refresh. Non-image uploads are copied to `~/.dsh-permission-remote/uploads/` and follow the transfer ceiling and timeout on the settings page: 1 GiB and no deadline by default. A byte ceiling of `0` means no ceiling. The copy keeps about 1 MiB of bytes in flight. An over-ceiling attachment is skipped with a warning and the turn continues; that attachment is not published as a remote path (chat uploads have no approval step).
- **`present` delivers a path, like everywhere else.** Tool calls still verify the file over SSH; only the path handed to the card changes. With a real mount the placeholder IS the remote file, so the card opens whatever that file holds when you click it. Without a mount the placeholder is empty, so the plugin still copies the bytes into a content-addressed local snapshot (`<placeholder root>/.deliverables/<sha256>/<name>`) as a fallback; that copy is read-only and immutable, expires after 30 days, and is capped at 1 GiB. Details: [detailed notes](docs/advanced.md#交付文件present).
- **File tools already use the official `dsh-tool-fs` surface.** `read`, `write`, `edit`, `read_image`, and `apply_patch` keep DSH schemas, validation, and approvals; the plugin only implements the remote `ctx.fs` backend methods such as `writeText`/`editText`/`patchText`, never a local write to the placeholder.
- **Optional `apply_patch` / `str_replace_editor`** follow the composition. Since DSH 0.2.3 `apply_patch` defaults to the resolved `edit` value (`applyPatch ?? edit`), so a preset with `edit` on offers it unless the row sets `applyPatch: false`; `str_replace_editor` still comes only from mounting its own package. They then run remotely under the same Permissions, approval, and sandbox; a patch is preflighted first and is not rolled back on failure. Details: [detailed notes](docs/advanced.md#可选的-apply_patch--str_replace_editor).
- **Windows-hosted DSH** exposes only the remote `bash` in a remote workspace; `pwsh` / `powershell` / `cmd` are filtered and guarded. A `complete: true` persona is not rewritten.
- **Project instruction files** (`AGENTS.md`, `CLAUDE.md`, and `.local`) are read through the filesystem service, so placeholder paths read the remote copy; global files under `$DSH_HOME` stay local.
- **Run Code runs on the SSH host in a remote workspace.** It uses the host's exact official PTC worker; `process.env` is empty and per-call, persistent-in-memory, scoped-repl, and vm-script modes are supported.
- Direct Linux or macOS only; no jump hosts or Windows remotes. A dropped connection fails the running operation and files already written stay on the remote.

### Development

```sh
npm install
npm test          # no skips allowed; see below
npm run test:ci   # also fails when the official tool packages are missing
npm run typecheck
npm run build
```

`lib/` is the install entry point, so rebuild after changing source: `npm test` runs `check:lib` first, which rebuilds in memory and compares bytes against the committed `lib/`. A stale or missing bundle fails the run instead of letting the suite pass against old output.

Both `npm test` and `npm run test:ci` go through `test-gate.mjs`, which exits non-zero when any test was skipped, when zero tests ran, or when no summary was produced — a skipped test proves nothing. Skips have three sources (no official DSH tool packages, no `bash`, no `rg`) and the failure names them. `npm run test:raw` prints the raw `node --test` output without the gate. `npm run test:ci` additionally sets `DSH_REQUIRE_OFFICIAL_TOOLS=1`, turning a missing install into a failure that names the cause.

The integration specs need a real DSH installation. They locate it through `tests/helpers/official-anchor.ts`, which uses `DSH_INSTALL_ROOT` or walks up from the running process, so a global install needs no configuration while a normal dependency install (or CI) needs the variable:

```sh
DSH_INSTALL_ROOT=/path/to/node_modules/@deepseek-ai/dsh npm run test:ci
```

### Releasing

Push a `v*` tag and [.github/workflows/release.yml](.github/workflows/release.yml) publishes to npm — no manual `npm publish`, and no npm token stored in the repository (it uses npm Trusted Publishing / OIDC):

```sh
npm version patch --no-git-tag-version
git commit -am "release 0.22.2"
git tag v0.22.2 && git push --tags
```

Before publishing, the workflow runs `npm ci`, installs a DSH build for the integration specs, `typecheck`, `test:ci` (zero skips), checks the tag against `package.json`, installs the packed tarball to prove it loads, then `npm publish --provenance`. Any failing step stops the release.

`lib/` is built locally and committed; CI only verifies it. `check:lib` guarantees the committed bundle is what the current source builds.

Once, as the package owner, register this workflow as a trusted publisher:

```sh
npm trust github dsh-permission-remote \
  --repo weicy98/dsh-permission-remote \
  --file release.yml --allow-publish
```
