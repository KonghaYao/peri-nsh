# NSH 本机服务与 Swarm Mini

Web 是默认 target，原生桌面客户端是显式 opt-in 的 client target（`client:dev` / `client:test`）；默认 dev 和 test 不运行客户端。Web 和原生桌面共用一个只监听 `127.0.0.1` 的 Node.js 22+ 服务。它负责启动 Mini、检查网关和转发会话操作。Mini 的部署密钥只在服务端使用。工作台面向可信的单用户电脑，请勿把端口转发到其他主机。环境变量见[环境变量控制表](../docs/environment-variables.md)。

## 从源码启动

先执行 `mise install --locked` 安装 Node.js、Python 3 与 NSH。使用托管模式（仅 Linux x86_64/aarch64，依赖 peri-mini Linux 发布物）时，按 [Mini 本机运行指南](https://github.com/KonghaYao/peri/blob/main/docs/reference/swarm-mini.md) 准备本机模型配置和平台依赖，在仓库根目录执行 `mise -E mini install --locked` 安装 Peri Mini runtime（`peri-swarm-mini`、`peri-sandbox`、`pgboxdb`），再执行 `mise -E mini run mini preflight` 检查环境。独立运行的 Mini 或其他平台可按[外接说明](#接入独立运行的-mini)直接连接。

以下命令在仓库根目录执行。默认使用 Web。`npm run dev`（`nsh dev --target web --host 127.0.0.1`）仅启动绑定 `127.0.0.1` 的 Web 开发宿主用于 UI 预览，不运行 `bridge/server.mjs`、不代理 `/api`，因此不能配对、自动进入或连接 Mini；完整工作台必须打包后启动本机服务，由 bridge 同源提供页面和 API。

```sh
# 仅 UI 预览：绑定 127.0.0.1 的 Web 开发宿主，不含 bridge 服务或 /api 代理
npm run dev

# 完整工作台：打包页面并启动本机服务（同源提供页面和 API）
nsh package --target web
mise -E mini exec -- node bridge/server.mjs --cwd /absolute/path/to/project
```

原生桌面客户端按需显式启动（兼容别名 `npm run desktop` 指向同一命令）：

```sh
mise -E mini exec -- npm run client:dev -- --cwd /absolute/path/to/project
```

终端启动输出会打印带一次性 token 的自动进入地址 `http://127.0.0.1:<port>/?token=<token>`。前端读取 URL 中的 token 后会立即从地址栏清除该参数；服务端仅在带同源网页成功配对并返回 `X-Peri-Web-Session` 时消费 token，非法、失败或断连请求不会消耗 token，同一 token 二次使用返回 401。失败后可重新打开终端打印的 URL（若 token 仍有效）或手动输入配对码；成功配对后需重启 bridge 获取新 token。`npm run dev` 仅为 UI 预览，无 bridge API，不支持自动进入。网页手动配对默认打开 `http://127.0.0.1:49168/`。`client:dev` 启动器优先使用完整桌面包里的原生程序。源码版在客户端目录运行 PATH 中的 NSH 0.11.0。macOS 打包目录中的 `Peri.command` 会验签并启动服务和应用。

网页可打开终端打印的一次性自动进入 URL，或手动输入终端显示的本次配对码；桌面还需填写服务端口。配对码只在标准错误输出接入交互终端时打印，每次启动都会更换。关闭启动器打开的桌面窗口，或在终端按 Ctrl+C，会关闭本机服务并等待自己启动的 Mini 排空。

### 托管与复用

默认调用 mise 安装的 `peri-swarm-mini` 发行包内的 `scripts/mini.py up`（与 `mise -E mini run mini up` 相同），用 `PERI_MINI_DATA` 指定状态目录，默认是 `~/.local/state/peri-mini`。未设置 `PERI_NSH_MINI_SUPERVISOR` 时，桥从 `PATH` 中的 `peri-swarm-mini` 推导同一安装目录的 supervisor；显式设置该变量可指向兼容 `mini.py` 的绝对路径。Mini 的目录锁决定是否已经有可复用的实例。只有在 supervisor 报告就绪、`/healthz` 正常且受保护的会话接口通过鉴权后，工作台才接受请求。当前 peri-mini 发布物只提供 Linux x86_64/aarch64，其他平台请使用外接模式。

本机服务只向自己的前台子进程发送关闭信号，保留原有实例、数据库和用户文件。主管进程因信号退出、返回非零状态或排空超时均视为关闭失败。若复用的实例退出或替换，请重启本机服务。多个工作台复用同一实例时，最先启动它的工作台退出会使其他工作台失去连接。需要独立生命周期时请使用下节的接入方式。

### 接入独立运行的 Mini

建议使用与工作台同一版本的 Mini。启动时的健康检查和会话列表请求不验证停止功能。网关必须支持带 `turn_id` 的 `agent.session.input.cancel`；如果停止请求被拒绝，先核对目标回合和服务版本，不要改发无目标的取消请求。只有收到目标回合的取消终态才表示已取消。

在运行本机服务的终端设置以下两个环境变量。地址只能是本机 IPv4 回环上的 HTTP 端口。服务会验证密钥和网关协议，连接失败不会另起实例。

```sh
export PERI_NSH_MINI_URL=http://127.0.0.1:8080
read -rs -p 'Mini API key ' PERI_SWARM_API_KEY
export PERI_SWARM_API_KEY
mise exec -- node bridge/server.mjs --cwd /absolute/path/to/project
unset PERI_SWARM_API_KEY PERI_NSH_MINI_URL
```

以上示例使用 Bash。桌面可将启动命令换为 `mise exec -- npm run client:dev -- --cwd /absolute/path/to/project`。Windows 和 macOS 使用外接模式连接已运行的 Mini。不要将部署密钥填入桌面配对栏、网页、URL 或启动命令行。

## 启动参数

| 参数 | 作用 |
| --- | --- |
| `--cwd DIR` | 从真实路径派生会话分区，默认取当前目录。 |
| `--repos-dir DIR` | Git 克隆根目录，须为非空路径；默认 `$XDG_DATA_HOME/peri-nsh/repos`（未设置时为 `~/.local/share/peri-nsh/repos`）。实际目录为 `<DIR>/<sha256(realpath --cwd)>/<projectId>/<repoName>`，不写入 `--cwd`。 |
| `--port PORT` | 选择工作台端口，0 表示自动选择。 |
| `--offline` | 仅供托管模式兼容旧命令。Mini 始终使用预装依赖。要让 mise 离线运行，另设 `MISE_OFFLINE=1`。它不是 MCP Market 网络开关；Market 是否可用由全局配置的来源和请求决定，真正无网时仍可读取全局 MCP 配置和卸载。 |
| `--dist DIR` | 网页资源目录，默认 `.nsh/out/Peri/`。只指定可信的打包产物。 |
| `--desktop EXE` | 在 `bridge/server.mjs` 启动时固定桌面程序，网页只能请求打开该程序。 |
| `--launch` | 搭配 `--desktop` 在服务就绪后启动桌面端，退出时关闭服务。 |

服务按规范化工作目录的 SHA-256 值过滤会话，并核对会话标识和元数据。新建会话使用 Mini 的 `environment.type = "none"`。**`--cwd` 只标识工作台分区，不会挂载或同步本机项目文件。** 实际文件和命令执行位置由 Mini 管理。不同分区的会话无法通过本机接口交叉读取或写入。Git 中心克隆写入 `--repos-dir`（默认数据目录），不会写入 `--cwd`；项目工作树使用 Mini 原有的会话目录路径。

## 本机接口

统一使用 POST 和 `Content-Type: application/json`。无参数时传 `{}`。所有 API 首次配对都要提供 `Authorization: Bearer <本次配对码>`，包括 `/api/info`；启动输出的一次性 launch token 仅可用于同源网页首次成功 `POST /api/info` 配对，前端读取后立即从地址栏清除该参数，服务端只有通过校验并实际返回 `X-Peri-Web-Session` 时才失效，失败、非法或断连请求不会消耗 token，再次使用返回 401。网页还须来自本机服务同源并发送 `X-Peri-Client: nsh-1`。网页配对成功后，`/api/info` 在 `X-Peri-Web-Session` 响应头返回本次启动专用的 Web 令牌。后续网页请求可把它用作 Bearer 凭据，原生请求继续使用配对码。网页仅在当前标签页的 `sessionStorage` 暂存令牌，不保存原配对码。

先请求 `/api/info` 核对工作目录，后续请求携带 `X-Peri-Instance: <instanceId>`。服务重启会更换实例标识。HTTP 409 表示请求冲突或绑定过期，先核对服务和会话，不要自动重发草稿或审批。

| 路径 | 请求与结果 |
| --- | --- |
| `/api/info` | 返回 `cwd`、`version`、`instanceId`、`desktop`、`dotSessionId`、`backend: "mini"` 和 `miniMode`。后者为 `managed`（含复用）或 `external`。 |
| `/api/list` | 可传 `cursor`，列出当前工作目录分区内的会话。每页重新核对并返回 `dotSessionId`。 |
| `/api/prepare` | 新建可传 `title` 和 `model`，后者为至多 256 字节的提供方模型 ID。省略即用默认模型。重试新建时沿用 `Idempotency-Key` 请求头（13 位毫秒时间戳、连字符和小写 UUID）。恢复传 `sessionId`，不接受标题、模型或创建标识。两者均可传 `projectId`，格式与 `/api/git/clone` 一致，仅供 bridge 准备项目工作树，不转发给 Mini。返回 `{sessionId, model?}`，不返回 cwd。 |
| `/api/load` | 只传 `sessionId` 读取最新一页及活动回合。用返回的 `older` 或 `newer` 作为下一次的 `cursor`，读取相邻完整回合。消息按时间正序返回，消息中的 `turnId` 标识所属回合，用于翻页时对齐实时消息。没有该方向的游标即到边界。 |
| `/api/search` | 传 `sessionId`、`query` 和从零开始的 `index`。按消息统计，不区分大小写。返回目标页、命中总数 `total`、实际序号 `index`、页内行号 `focus`。无结果时消息为空且 `focus = -1`。若仅工具预览外有匹配，会附上最多 180 个字符的 `excerpt`。 |
| `/api/contains` | 传 `sessionId` 和 `query`，返回 `sessionId` 和布尔值 `matched`，用于跨会话查找。 |
| `/api/export` | 传 `sessionId`，按需返回完整的消息投影，保留工具预览的长度上限。 |
| `/api/dot` | 获取当前分区的 dot 会话。首次打开时创建，已有会话失效时重新创建并标记 `recovered`。 |
| `/api/workspace` | 读取当前规范化工作目录对应的工作区快照。存在时返回 `{revision, workspace}`；无记录时返回 `{revision: "", workspace: null}`。 |
| `/api/workspace/save` | 传 `baseRevision` 和完整 `workspace`，返回新的 `{revision}`。`baseRevision` 不匹配时返回 HTTP 409 和 `code: "workspace_conflict"`，不覆盖他人写入。字段按 `shared/workspace.mjs` 校验并只保留白名单字段：workspace 序列化总上限 8 MiB、资料（sources）单独上限 3 MiB；请求体上限为 8 MiB + 64 KiB，足以容纳任何通过共享校验的 workspace 及外层字段。 |
| `/api/git/github` | `{}`。探测本机 `gh` 并运行固定参数 `gh repo list --limit 50 --json nameWithOwner,description,isPrivate,url`。返回 `{status:"ready",repos:[{nameWithOwner,description,isPrivate,url}]}`，或 HTTP 200 的 `{status:"unavailable",reason,message}`；`reason` 为 `gh_missing`、`gh_not_logged_in`、`gh_failed`、`gh_timeout`、`gh_output_limit` 或 `gh_bad_response`。不返回 stderr、账号或令牌。 |
| `/api/git/clone` | 传 `{projectId,url}`（`projectId` 为 `[A-Za-z0-9_-]{1,64}`，拒绝 `__proto__`/`constructor`/`prototype` 等保留键）。校验后异步启动克隆并立即返回当前状态 `{projectId,status,path?,error?,code?,url?,updatedAt}`，`status` 为 `queued`、`cloning`、`ready` 或 `failed`。同一项目首个请求在 await 前同步占位：同 URL（含 `.git` 及 SSH 默认端口等价）直接返回当前状态且不重复启动；活动期间请求不同 URL 返回 HTTP 409 `code: "clone_in_progress"`，不启动新任务、不影响旧任务，旧任务完成后再请求新 URL 才会开始。目标已是同一 URL 的仓库时直接返回 `ready`；目标冲突或为符号链接时返回 `failed`/`clone_conflict` 且不覆盖。非法参数返回 `400 invalid_input`；仓库根目录、workspace 目录或状态文件为符号链接/越界时返回 `409 git_target_unsafe`。 |
| `/api/git/status` | 可传 `{projectIds?: string[]}`，返回 `{states: Record<projectId, GitCloneState>}`；不传时返回当前 workspace 记录的全部状态。每个 `projectId` 同样限制为 `[A-Za-z0-9_-]{1,64}` 并拒绝原型保留键，最多 256 个；前端只为当前带 Git 绑定的项目查询状态。 |
| `/api/mcp` | `{}` 直接读取 Peri 全局 settings 中已持久化的 MCP 配置；`{sessionId, serverName?}` 不再读取在线运行态，固定返回 `403 mcp_session_unsupported`，不联系 Mini。 |
| `/api/mcp/market/list` | 传可选 `q`、`cursor`、`source`（配置别名或规范化 URL），由 nsh 后端直接访问已配置的 Registry；空 `q` 不发送，短搜索在本地拒绝。 |
| `/api/mcp/market/detail` | 传 `name`、精确 `version`（拒绝 `latest`）和可选 `source`，由 nsh 后端读取 Registry 详情并转换受控安装计划。 |
| `/api/mcp/check` | 传可选 `localName`，只读检查受管全局实例是否有更新；不传时检查全部受管项。 |
| `/api/mcp/install` | 传 `name`、`version`、`localName`、`planTag` 和可选 `sessionId`，提交全局安装并返回收据。 |
| `/api/mcp/uninstall` | 传 `localName`、`entryTag` 和可选 `sessionId`，卸载全局受管条目并返回收据。 |
| `/api/mcp/update` | 传 `localName`、精确 `version`、`planTag` 和可选 `sessionId`，更新全局受管条目并返回收据。 |
| `/api/mcp/doctor` | 传可选 `localName`、`deep`，读取 MCP 诊断报告；`deep=true` 必须同时指定 `localName`。 |
| `/api/send` | 传 `turnId`、`sessionId` 和非空 `text`，返回 NDJSON。按 Mini 持久化的 UTF-8 JSON 计算，含文本转义、角色和输入 UUID，最多 1 MiB。 |
| `/api/resume` | 传 `sessionId` 和历史中的活动 `turnId` 继续读取回合，不重复提交输入。若旧输入超过 Mini 的存储上限，网关仍按根消息的稳定 ID 归属回复与工具记录，无法还原已截断的正文。 |
| `/api/cancel` | 传 `turnId` 请求取消。桥将当前读取的 Mini 回合 ID 作为 `turn_id` 交给网关核对，目标已变化时返回 409。结果以后续回合终态为准。 |
| `/api/permission` | 传 `turnId`、`requestId` 和 `optionId`（`approve` 或 `deny`）。 |
| `/api/answer` | 传 `turnId`、`requestId` 和 `action`。选择 `accept` 时带上按问题 ID 组织的 `content`，值为字符串或字符串数组。选择 `decline`、`cancel` 时省略 `content`。 |
| `/api/desktop` | 打开启动时指定的程序，不接受命令、路径或额外参数。 |

每次读取均核对工作台归属。历史游标绑定当前服务实例、会话和方向，重启后请重新打开会话。常规页以 64 个上游条目为目标，多读一个条目判断边界。跨页的单个超长回合会读完再返回。多帧条目触发 `items_scan_limit` 时，在同一位置缩小上游页重试一次。

搜索词去除首尾空白后须非空，原文长度不超过 4096。首次搜索在 Node 服务内读取官方条目和回合，索引消息正文、思考摘要、计划和工具内容。仅缓存可核对版本的空闲会话，每次命中前重查会话状态及版本。每个服务最多保留四份索引，总估算预算 16 MiB，60 秒过期。超额查询改为分批扫描，保留命中附近的回合，不缓存残缺索引。连接中断时取消上游请求。

`turnId` 使用 1 至 128 个 ASCII 字母、数字、下划线或连字符。单个工作台同时只读取一个前台回合，期间仍可查看会话列表、其他会话的历史和 MCP 管理，也可提交审批、回答或取消。流按换行分帧，处理 `done` 或 `error` 后结束。网络中断只会停止本地读取，重新载入会话后可通过 `resume` 追赶。

创建会话时取消发送会中止上游请求，Mini 已提交的会话仍保留。在当前窗口重试同一份未修改的草稿时复用创建标识。关闭 MCP 只读请求会中止对应的上游读取；MCP 写请求进入发送阶段后不会因客户端断开而取消，桥在回写响应前检查连接状态。

发送结果不明时，失败草稿保留原 `turnId` 和会话、完整输入的摘要。再次发送相同内容时 Mini 通过原键查找已有回执，已接受的回合返回带 `existing: true` 的 `session` 帧。更换会话、改动输入、收到明确拒绝（`INPUT_REJECTED`）或回合执行失败（`TURN_FAILED`）后再次发送会生成新键。停止请求失败时继续读取原回合，直到收到终态或超时。

桥按 UTF-8 字节增量读取 Mini 的 SSE，单帧含分隔符最多 4 MiB。单行同样受此上限约束。收到超限帧、无效 JSON 或错误的数据结构时，桥通过协议错误结束读取，避免把格式错误当作断线反复重连。

工作区快照按规范化工作目录保存在 `$XDG_CONFIG_HOME/peri-nsh/workspaces/<sha256(cwd)>.json`（默认 `~/.config/peri-nsh/workspaces/`），不写入 `--cwd` 项目目录。目录权限 0700（已存在目录也会在写入时收紧为 0700）、文件和临时文件 0600，先以独占方式写入临时文件再 rename 原子替换，失败时清理临时文件。保存的读-改-写由跨进程目录锁串行化，并核对 `baseRevision` 生成新 `revision`；冲突返回 409 `workspace_conflict`。损坏或结构无效的文件返回 500 `workspace_unreadable` 并附带原字节 `raw` 供客户端备份，服务端不会覆盖原文件。服务端已有记录时以后端为准，不读取旧数据覆盖。桌面端同样通过 bridge API 读写工作区；旧桌面 `process.dataDir/workspaces/` 快照与旧 Web `localStorage` 仅在服务端无记录时由客户端一次性导入（桌面快照优先于过期的 Storage/localStorage），成功后旧桌面快照归档为 `.migrated` 备份且不再重复导入、旧 Storage/localStorage 键移除；导入或保存失败时保留旧数据并提供导出恢复入口。

dot 标识按规范化工作目录保存在 `$XDG_CONFIG_HOME/peri-nsh/workspaces.json`，默认 `~/.config/peri-nsh/workspaces.json`，权限为 0600。同一目录的首次创建由跨进程锁串行化，其他目录只在提交配置时共用写入锁。锁由进程号和随机标识共同标记，确认原进程退出后只移除该标记。创建前在配置目录暂存本次创建标识，写入失败或进程中断后重试仍使用同一 Mini 会话。

配置损坏时保留原文件。映射不可读或新标识尚未提交时，`/api/info` 和 `/api/list` 返回 `dotUnavailable: true`。工作台保留已归属的会话，暂停自动导入。打开 dot 可查看错误或重试创建，修复后刷新会话列表即可恢复导入。

## Git 克隆与 GitHub 仓库列表

Git 绑定是项目记录中的可选字段 `projects[].git = {url}`，由 `shared/git-url.mjs` 在前后端共享校验：只接受 `https://host/owner/repo[.git]`、`ssh://git@host/...` 和 `git@host:owner/repo[.git]`；拒绝 `file://`、`ext::`、带用户名/密码的地址、查询参数/片段、空白/控制字符、以 `-` 开头和超过 2048 字符的地址。校验通过后按小写主机名、去尾部斜杠规范化；凭据从不保存或回显。旧项目没有 `git` 字段仍保持合法，workspace 版本不变。

### 目录、状态与生命周期

- 克隆根目录由 `--repos-dir` 指定，默认 `$XDG_DATA_HOME/peri-nsh/repos`（未设置 `XDG_DATA_HOME` 时为 `~/.local/share/peri-nsh/repos`）；实际仓库目录为 `<reposDir>/<sha256(realpath cwd)>/<projectId>/<repoName>`。`repoName` 从 URL 最后一段派生并去掉 `.git`，只允许单段安全字符，拒绝 `.`、`..`、路径分隔符和控制字符。`--cwd` 目录不会被写入。仓库根目录、workspace 目录和 `git-state.json` 不得是符号链接或指向仓库根目录之外；检测到异常时拒绝并返回 `git_target_unsafe`，不会写入外部目录。
- 克隆状态保存在 `<reposDir>/<workspaceHash>/git-state.json`（目录 0700、文件 0600、`writeAtomic` 原子替换），结构为 `{version:1, projects:{<projectId>:{status,path?,error?,code?,url?,updatedAt}}}`。它不写入 workspace 快照，也不改变 `workspace/save` 的 `revision`；两种存储可以独立写入。写入使用 `bridge/file-store.mjs` 的跨进程目录锁，并在持锁时读取磁盘状态、按项目 `updatedAt` 合并后再原子替换，因此不同 bridge 实例克隆不同项目时不会互相覆盖状态。多个实例同时操作同一 project/workspace 时仍无法完全避免竞争，建议同一 workspace 只运行一个 bridge 实例或避免并发操作同一项目。
- `POST /api/git/clone` 先校验参数并同步占位，再检查目标并写入 `queued` 状态后立即返回；后台任务转为 `cloning`，退出码 0 且临时目录完整后 `rename` 到最终路径并变为 `ready`，任何错误、超时或中断都落为 `failed`，不会留下悬挂的 `cloning`。同一项目同时只允许一个任务（同 URL 幂等返回当前状态，不同 URL 返回 409 `clone_in_progress`），不同项目可并行；Git 路由不占用聊天前台回合的 `busy`/读取槽位。
- 克隆在项目目录内以 `.clone-<random>` 临时目录进行，同一文件系统内成功后 `rename` 到 `<repoName>`；失败、超时、取消或桥关闭时只清理本次创建的临时目录，绝不删除已有最终目录。目标已存在为符号链接、非目录、非 Git 仓库或 remote 不匹配时返回 `failed`/`clone_conflict` 并保留用户文件；若目标已是同一 URL 的仓库（`.git` 存在且 `remote.origin.url` 规范化后匹配，忽略 `.git` 后缀与 SSH 默认端口 22）则幂等返回 `ready`。Lstat 与 rename 之间仍存在极窄的并发窗口（POSIX rename 可替换该瞬间出现的空目录），不会主动删除最终路径。
- bridge 重启后，原 `queued`/`cloning` 记录恢复为 `failed`/`clone_interrupted` 并可重试；`ready` 记录在目录或 `.git` 丢失时降级为 `failed`/`clone_missing`（启动和 `/api/git/status` 都会校验）。状态文件损坏时按空记录启动，不覆盖原文件，下一次状态变化时重新原子写入。
- 清除项目 Git 绑定或移除项目不会删除中心克隆、已有工作树或状态记录。`/api/git/status` 只返回当前 workspace（按 `realpath --cwd` 哈希隔离）的状态；前端只查询当前带 Git 绑定项目的 id，并在展示前核对 `state.url` 与当前绑定，避免将旧克隆显示为已就绪。

### 项目会话工作树

- 仅托管 Mini（含复用）支持。在 `/api/prepare` 中，bridge 按 `projectId` 查当前工作区快照的 `git.url`，与中心克隆的 `ready` 状态和仓库 origin 核对。不为 dot 准备工作树；外接 Mini、无法确认 dot 映射或工作目录、项目无绑定、克隆未就绪、中心仓库尚无 HEAD 提交或地址不匹配时，继续原 prepare 流程。消息不附带本机仓库路径。
- 目标固定为托管实例的 `$PERI_MINI_DATA/workspace/<logicalId>`。新会话先准备工作树再向 Mini 发起创建，仍使用 `environment: {type:"none"}` 且不传 cwd，Mini 可在初始化时加载仓库的配置、`CLAUDE.md` 和技能。已有会话先向 Mini 读取并核对 cwd；首次补齐空目录不会刷新已冻结的上下文。两种情况都不会改变会话工作目录路径。
- 同一目标用目录外的跨进程锁串行化。Bridge 在中心克隆中执行 `git worktree add --detach -- <target>`；只使用空目录、不存在的新会话目录，或复用同一个中心仓库已注册的工作树。拒绝符号链接、越界、与受保护目录（`--cwd`、中心仓库根目录、中心克隆）重叠或已被其他内容占用的目录；`workspaceRoot` 自身不得是 Git 仓库或裸仓库，但允许位于外层 Git 仓库内（例如本地 dev 的 `.peri/dev/mini-data/workspace` 布局）。中心仓库尚无提交时跳过工作树准备，不创建或改动会话目录。不覆盖现有文件，不切换工作树，不改中心克隆的已跟踪文件。路径不安全返回 `git_target_unsafe`，目录冲突返回 `worktree_conflict`；工作树失败时不发送消息，草稿保留。
- 工作树操作使用同一受限子进程运行器，禁用检出 hooks、交互提示和 Git 网络协议，使用受限环境、输出上限和每条命令 20 秒超时。不会自动拉取子模块。错误不返回原始 Git 输出。锁只协调 bridge 请求，不提供同用户进程隔离；中断后若已有残留文件，不自动清理。工作树路径只由 Git 记录，不写入克隆状态、工作区快照或客户端 prepare 响应。

### 进程、环境与错误码

克隆固定执行 `git clone -- <url> <tempDir>`（`shell: false`，`stdio: ['ignore','pipe','pipe']`，`cwd` 为项目目录），默认超时 10 分钟。子进程环境删除 `PERI_*`、`PG*` 和 `DATABASE_URL`，保留 `HOME`、`PATH`、`SSH_AUTH_SOCK` 与用户 Git credential 配置，并设置 `GIT_TERMINAL_PROMPT=0`。超时或桥关闭时会终止整棵子进程树：POSIX 以独立进程组启动（`detached: true`），先向进程组发送 `SIGTERM`，约 200ms 后发送 `SIGKILL`，若管道仍被子进程占用，再等待约 300ms 后销毁 stdio 并结束任务；Windows 使用 `taskkill /pid <pid> /T /F` 并回退到 `child.kill`，平台差异由有限宽限兜底。临时目录随后清理，任务在合理时间内落为 `failed`/`clone_timeout` 或 `clone_interrupted`。stderr 最多保留 64 KiB；失败消息限制 800 字符并清洗 URL userinfo、`ghp_`/`github_pat_`/`gh*_` 等令牌、`Authorization`/`Bearer`/`Basic` 凭据、`GH_TOKEN`/`GITHUB_TOKEN`/`PGPASSWORD` 以及任意 `*_TOKEN`/`*_PASSWORD`/`*_SECRET`/`*_API_KEY` 的 `=`/`:` 赋值和 JSON 字段，大小写不敏感。Git 不读取或写入 Mini 会话目录，不修改 `prepare` 请求或会话 cwd；克隆文件只存在于 bridge 主机。

克隆失败的 `code` 定义在状态对象中（不是 HTTP 错误码）：

| `code` | 含义 |
| --- | --- |
| `clone_failed` | git 退出非零或启动/落盘失败；`error` 为清洗后的有界说明。 |
| `clone_auth_failed` | git 认证/权限错误（凭据、SSH 密钥或仓库不可见）。 |
| `clone_timeout` | 超过克隆超时，进程树已终止且临时目录已清理。 |
| `clone_conflict` | 目标路径已存在且不是匹配的仓库，或为符号链接/非目录；未覆盖任何文件。 |
| `clone_interrupted` | bridge 关闭或任务被中断；可再次调用 `/api/git/clone` 重试。 |
| `clone_missing` | 状态为 `ready`，但本地目录或 `.git` 已丢失。 |
| `clone_missing_git` | 未找到可执行的 `git` 命令。 |
| `clone_target_unavailable` | 无法创建项目目录或保存状态（权限等问题）。 |

`POST /api/git/clone` 的参数或 URL 校验失败统一返回 HTTP 400 和 `code: "invalid_input"`；`/api/git/status` 的 `projectIds`、请求字段白名单校验同样返回 400 `invalid_input`。活动克隆期间为同一项目请求不同 URL 返回 HTTP 409 `code: "clone_in_progress"`（不影响旧任务）；仓库根目录/workspace 目录/状态文件为符号链接或越界返回 HTTP 409 `code: "git_target_unsafe"`。前端收到 409 或响应 URL 与当前绑定不一致时显示待重试中文错误，不把旧 URL 的状态当作当前绑定的已克隆结果。

### GitHub CLI 仓库列表

`/api/git/github` 每次调用都在 `PATH` 的绝对目录中查找可执行文件（`access(X_OK)`，Windows 使用 `gh.exe`），不调用 `gh auth status`。执行固定参数 `gh repo list --limit 50 --json nameWithOwner,description,isPrivate,url`，不经过 shell，超时 15 秒，stdout 上限 512 KiB、stderr 上限 64 KiB；`gh` 环境保留 `GH_TOKEN`/`GITHUB_TOKEN`/`GH_CONFIG_DIR`，删除 `PERI_*`、`PG*`、`DATABASE_URL` 并设置 `GH_PROMPT_DISABLED=1`。退出码 0 时严格解析 JSON 数组（最多 50 项，要求 `nameWithOwner` 形如 `owner/repo`、`description` 为字符串或 `null`、`isPrivate` 为布尔、`url` 为合法 HTTPS Git 地址），只输出白名单字段并保持 gh 返回顺序；其他情况按原因返回 `gh_missing`、`gh_not_logged_in`、`gh_failed`、`gh_timeout`、`gh_output_limit` 或 `gh_bad_response`，HTTP 状态保持 200，不返回 stderr、账号或令牌。前端只在用户打开选择器时请求该接口；`gh` 不可用时仍可手动填写仓库地址。

## MCP 管理契约与安全边界

MCP 管理由 **nsh 的 Node 后端直接完成**：读取/写入 Peri 全局 settings 中的 MCP 配置，并直接访问本机配置声明的 Registry。Mini 只继续负责聊天与历史，不再参与 MCP 配置、Market 或运行状态；旧 Mini 没有 `/v1/peri/mcp` 路由也不会影响 nsh 的 Installed、Market、Check、Install、Update、Uninstall。nsh 仍保留 `/api/mcp/doctor` 只读诊断后端 API，但 MCP 管理面板不提供 Doctor 页签或面板。nsh 不调用 `peri` CLI、不执行 `npx`/MCP 服务/shell 命令，也不主动探测已安装的 MCP endpoint。

### 配置来源与布局

服务启动时按以下优先级只解析一次配置来源，HTTP 请求不能提供或选择文件路径：

1. 仅服务端编程调用的 `startBridge({ mcpSettingsFile })`。
2. 非空的 `PERI_SWARM_SETTINGS_JSON`：作为内存配置读取，始终 `writable=false`；该值可能包含秘密，不记录、不转储、不写入错误 cause。
3. 绝对路径 `PERI_NSH_MCP_SETTINGS_PATH`：文件模式；相对路径、控制字符或指向目录会在启动失败，不静默回退真实路径。`PERI_SWARM_SETTINGS_JSON` 生效时该变量被忽略。
4. `$HOME/.peri/settings.json`（默认；不使用 `XDG_CONFIG_HOME`）。

默认文件不存在时，仅当父目录存在、属主是当前用户且权限允许写入时返回空配置和 `writable: true`，首次写入才创建 0600 文件；父目录不存在不会自动 `mkdir ~/.peri`。目标不是常规文件/父目录异常/结构或解析失败/超过 8 MiB 返回 `503 mcp_config_unavailable`；注入模式、属主不符或文件/父目录不可写则读取成功但 `writable: false`，写请求返回 `403 mcp_config_read_only`。已是符号链接时解析到目标读写，不把符号链接替换成普通文件。

文档只校验 nsh 会解释或改写的字段：根和 `config` 必须是对象；`config.mcpServers` 与顶层 `mcpServers` 是名到对象映射；`config.mcpRegistries` 是别名到 `{url, disabled?}` 映射。未知字段、`$schema` 等完整保留。重复 JSON 键、超大整数（精度损失）、语法错误或非对象结构一律拒绝，不退回空列表。有效配置规则：

- 只有 `config.mcpServers`：读取嵌套映射。
- 顶层和嵌套都存在（Dual）：读取嵌套，顶层被遮蔽但完整保留；写入只改嵌套。
- 只有顶层：读取顶层；首次实际写入时把所有顶层条目迁入 `config.mcpServers` 并删除顶层键。
- 都没有：读取空映射；安装时创建 `config.mcpServers`。
- 卸载最后一个条目保留空对象，避免被遮蔽的顶层意外恢复。
- `config.mcpRegistries` 缺失或为空时只在内存使用默认来源 `peri-market` / `https://mcp-market.netlify.app`，不写回该字段；非空时完全按配置（包括全部禁用）。启用多个来源时 Market 请求和响应支持可选 `source`（配置别名或规范化 URL）与 `sources` 列表；请求中的来源只匹配本机已配置集合，绝不直接访问请求体 URL。单个坏来源 URL 属于配置错误 `503 mcp_config_unavailable`；全部禁用返回 `503 mcp_market_disabled`。

### 写入安全与并发

写入不直接复用会 `chmod` 目录的通用 `writeAtomic`，也不在 `~/.peri` 建锁。顺序为：进程内按规范化目标路径排队 + 位于用户运行时目录（不可用时按 UID 隔离的临时目录）的跨进程目录锁（0700，只含锁标记，等待超时 `409 mcp_write_busy`）；取得锁后重新读取原始字节与 `stat`；在内存中应用变更并校验名称、布局、目标条目、结构及 8 MiB 上限；在目标同目录独占创建 0600 临时文件、写入并 `fsync`，已有文件保留原权限位；提交前再次读取目标原始字节逐字节比较（内容变化清理临时文件并返回 `409 mcp_config_conflict`）；相同才 `rename` 原子替换，随后同步目录并回读确认。替换前失败原文件保持不变；rename 已发生后的同步/回读失败返回 `504 mcp_write_outcome_unknown`，不自动回滚或重试。服务不创建自动备份（避免复制含秘密的整份 settings）。服务端错误响应不包含路径、原始内容、解析位置或 OS 错误正文。

nsh 无法让 Peri Rust 宿主进程共享同一把锁，因此与官方 TUI 同时写 settings 时，“比较”与“rename”之间仍存在很短的竞态窗口：后写者可能覆盖先写者。nsh 会尽量缩小窗口并在无法确认时报告冲突或结果不明。已写入的配置就是标准 Peri 全局配置，代码回滚不会撤销它。

### 安装转换与安全策略

转换顺序与官方一致：先按数组顺序寻找 npm + stdio 包，再寻找 `streamable-http` remote；只接受精确版本，拒绝 `latest`。生命周期 `deleted` 禁止安装，`deprecated` 允许并附带受控警告，未知/缺失状态按不可安装处理。

- npm/stdio：必须是 `registryType: "npm"`、stdio、严格 npm 包名、与详情一致的精确版本、无 `fileSha256`、运行时为 `npx` 或省略、无包参数、运行时参数最多 `-y`/`--yes`、安全 HTTPS（或回环 HTTP）Registry 基址。生成配置为 `command: "npx"`、固定参数 `["-y", "--registry=<基址>", "<包>@<版本>"]` 和最少 `x-registry`，不经过 shell。
- streamable-http：URL 必须是公网 HTTPS 或真实回环地址 HTTP，拒绝 userinfo、query、fragment；生成配置只写 `url` 与 `x-registry`。
- 首版不安装需要必需环境变量、秘密或请求头的候选，不生成也不写入 `env`/`headers`/`inputs`；可选输入直接忽略。更新已有条目时只替换安装拥有的字段和 `x-registry`，原样保留 `disabled`、`dynamic`、`defer_loading`、`subscriptions`、`events`、工作区/来源策略、未知字段以及本地 `env`/`headers`（含大小写不同的已有 header 键和额外变量）。安装方式在 npm/stdio 与 HTTP 之间变化返回 `409 mcp_install_method_changed`。
- 展示 DTO 不含原始 Registry 对象或凭据；`plan` 只包含 `kind`、`transport`、`targetDisplay`、`identifier`、`registryBaseUrl`、`version`、`runtimeHint`、`warnings` 等只读字段，不是 nsh 会执行的命令。

### Registry 客户端与短句柄

Registry 客户端只向服务端配置的基址构造固定路径：`GET {base}/v0.1/servers?version=latest&limit=30`（有搜索时加 `search`）、`GET {base}/v0.1/servers/{encodeURIComponent(name)}/versions/{encodeURIComponent(version)}` 与 `/versions/latest`。总超时 15 秒、连接 5 秒；响应最多 2 MiB 边读边计数；只接受 JSON、UTF-8、未压缩响应和固定 `User-Agent: peri-mcp-registry/0.1`；匿名 GET，不发送 Authorization/Cookie/Referer，不使用 HTTP 代理环境变量，禁止跟随 3xx 重定向，响应里的 URL 永不成为下一次请求目标。错误映射：400/405/422 或本地不足 3 个 Unicode 码点的搜索/无效游标 → `400 invalid_input`（短搜索不发请求）；404 → `404 mcp_market_not_found`；401/403/5xx/连接失败 → `502 mcp_market_unavailable`；429 → `429 mcp_market_rate_limited`（`Retry-After` 解析并限制 0..300，同时写入响应头与 body）；超时 → `504 mcp_market_timeout`；重定向/非 JSON/结构非法/超限 → `502 mcp_market_bad_response`。上游错误正文从不转发。

上游分页游标不直接暴露给客户端：服务端保存有界、10 分钟过期的上游游标并返回 `mc1.` 加 16 字节随机句柄；句柄绑定来源与规范化搜索词，过期、淘汰、跨来源或跨搜索复用返回 `400 invalid_input`。计划标签 `mp1.` 绑定已审阅计划快照（来源、目录名称/精确版本、生成配置、操作类型，更新还绑定 `localName` 与当前条目指纹）；条目卸载标签 `me1.` 绑定 `localName`、当前条目安装指纹和操作。标签使用每个服务实例随机 HMAC-SHA256 密钥与长定时间比较，计划快照 30 分钟过期、进程重启或密钥更换后失效；失败分别返回 `409 mcp_plan_changed`/`409 mcp_config_conflict`。所有对外标签和游标都是远小于 500 字符的短值，完整值只保存在有界进程内存。

### HTTP 接口

MCP 路由不占用聊天前台回合槽位，也不与前台回合互斥。只读路由支持连接关闭时中止上游 Registry 请求；写路由不因浏览器断开取消，桥在回写响应前检查连接，客户端重连后以 Installed 和幂等结果确认。

- `/api/mcp`：`{}` 每次直接读当前 settings，返回 `{writable, servers:[{name,transport,disabled,registry?,canUninstall,entryTag?}]}`；`url` 识别为 `streamable-http`，`command` 识别为 `stdio`，未知形状仍列出但不可管理。只有当前有效映射中、非 Peri 保留名、带可解析 `x-registry` 的条目才 `canUninstall=true` 并返回短 `entryTag`。带 `sessionId`（含旧客户端与服务端探测）直接返回 `403 mcp_session_unsupported`，不联系 Mini，也不读取配置。绝不输出 `env`/`headers`/OAuth。
- `/api/mcp/market/list`：`{q?, cursor?, source?}`。`q` 可为空；非空去空白后按 Unicode 码点至少 3 个，判断在 nsh 本地完成。返回 `{source, sourceAlias?, sources?, items:[{name,version,description,status,title?}], nextCursor?}`，`nextCursor` 为 `mc1.` 短句柄。
- `/api/mcp/market/detail`：`{name, version, source?}`，必须精确版本（`latest` 与含空白/控制字符在入口拒绝）。返回 `{source, sourceAlias?, name, version, description, status, title?, install}`；不可安装时仍返回 200 与 `allowed:false`/受控 `reason`。`allowed=true` 时包含 `suggestedName`、`planTag`、`plan` 等。
- `/api/mcp/check`：只读 `{localName?}`。指定 `localName` 时必须是受管现有条目（不存在 `404 mcp_server_not_found`，非受管 `422 mcp_not_registry_managed`），Registry 请求失败按 Registry 错误返回。不传时扫描全部可管理条目，并发上限 3、总时长有界；单项无来源/来源禁用/请求失败/安全策略不允许写成 `status: "unavailable"` 与受控 `reason`，不使整页失败；调用方取消立即中止。比较版本与安装指纹，同版本但指纹不同也返回 `update_available`/`installChanged:true`；`observedAt`/`checkedAt` 为同一 UTC ISO 时间。
- `/api/mcp/install`：提交 `{name, version, localName, planTag, sessionId?}`，不接收来源或安装配置。先验证标签和计划，确认来源仍启用，再原子写入。同名且同一计划返回 `unchanged/already_installed`，内容不同返回 `409 mcp_name_conflict`；标签失效不能借已安装绕过确认。带 `sessionId` 的旧客户端仍正常写入配置，但回执固定为 `runtime.status="skipped"`。
- `/api/mcp/uninstall`：提交 `{localName, entryTag, sessionId?}`，只删除受管条目并保留空映射；已不存在返回 `unchanged/already_absent`；手工/内置项 `422 mcp_not_registry_managed`；指纹不符 `409 mcp_config_conflict`。
- `/api/mcp/update`：提交 `{localName, version, planTag, sessionId?}`；只接受当前审核过的更新计划，保留本地策略与未知字段；同版本同指纹返回 `unchanged/already_up_to_date`；条目被其他窗口修改返回 `409 mcp_config_conflict`，安装方式改变 `409 mcp_install_method_changed`，计划过期/重启 `409 mcp_plan_changed`。
- 写回执固定为 `{config: "committed"|"unchanged", outcome, name, appliesTo: "new_host_assemblies", runtime: {status: "skipped", reason: "当前版本不提供会话热应用；配置会在新的宿主装配时生效。"} }`，可按操作附带 `fromVersion`/`toVersion`；绝不返回 `applied`/`result`，也不声称当前会话已连接或已移除。
- `/api/mcp/doctor`：只读静态诊断 `{localName?, deep?}`；`deep=true` 必须带 `localName`。该接口仅作为后端 API 保留，MCP 管理面板不提供 Doctor 入口或面板。不发网络请求、不探测 MCP endpoint。根节点说明全局配置可读；每项检查名称、安装形状、受管元数据一致性、来源存在/启用、npm 参数或 HTTP URL 安全规则；禁用项 `skip`，手工项 `warn`，受管问题 `fail`，本地 `env`/`headers` 只提示“存在本地认证配置，未验证”（不含键值），连通性节点为 `unknown` 而非 `pass`。`deep=true` 仍返回 200，并增加 `mode:"deep"`、`status:"unknown"`、`blocking:false` 节点说明当前后端无法执行宿主深度诊断；节点总数/深度在进入白名单投影前限制在 256/8。
- 名称校验：`localName` 与 Peri 配置权威一致——非空、ASCII 字母数字/下划线/连字符、最多 4096 字符，拒绝不区分 ASCII 大小写的 Peri 保留名（`peri`、`workspace`、`web`、`artifact`、`cron`、`monitor`、`workflow`、`kanban`）。前后端共用 `shared/mcp-limits.mjs` 的字段上限，列表/标签/游标不会被 UI 预先截断。

错误响应仅暴露白名单 `{error, code?, retryAfter?}`：`400 invalid_input`；`403 mcp_config_read_only`/`mcp_session_unsupported`；`404 unknown_agent`/`mcp_server_not_found`/`mcp_market_not_found`；`409 mcp_name_conflict`/`mcp_config_conflict`/`mcp_plan_changed`/`mcp_write_busy`/`mcp_install_method_changed`；`422 mcp_not_installable`/`mcp_not_registry_managed`；`429 mcp_market_rate_limited`；`502 mcp_market_unavailable`/`mcp_market_bad_response`/`mcp_catalog_unavailable`；`503 mcp_config_unavailable`/`mcp_market_disabled`/`mcp_doctor_unavailable`；`504 mcp_market_timeout`/`mcp_catalog_timeout`/`mcp_doctor_timeout`/`mcp_write_outcome_unknown`。`mcp_mini_*` 错误码只为旧兼容保留，新 MCP 路径不再产生。所有响应仍经 `bridge/managed/mcp.mjs` 的 `projectInstalled`/`projectMarketList`/`projectMarketDetail`/`projectCheck`/`projectReceipt`/`projectDoctor` 白名单投影，丢弃未知字段、清理控制字符并限制树深度与节点数。

已知限制：不提供当前会话在线 MCP 列表、工具/资源发现、连接状态或热应用（Mini HTTP 没有 ACP 控制面，写入只在新的 Peri 宿主装配时生效）；不提供 Registry 来源增删改 UI；不保存/回显凭据；不执行命令/npm；不自动备份。

测试全部使用临时目录、合成 settings 文件和 `tests/node/mcp-fixture.mjs` 的回环 Peri Market `/v0.1` 形状 (server + `_meta["io.modelcontextprotocol.registry/official"]`、`packages[]`/`remotes[]`、`metadata.nextCursor`、短搜索/非法游标 422、404、429、503 等)；不读取真实 `$HOME/.peri/settings.json`、不访问公网。MCP bridge 测试同时断言操作期间对内嵌 Mini 的 `/v1/peri/mcp/*` 请求数为零。真实 Registry 联网检查仅可作为可选 dogfood，默认测试不依赖。

## 代码入口

- [server.mjs](server.mjs) 组装服务和命令行入口。[mini.mjs](mini.mjs) 管理 Mini 进程与连接，[dot.mjs](dot.mjs) 维护工作目录到助手会话的映射。
- [http/](http/) 负责请求校验、静态文件与前台回合的独占和释放。
- [managed/transport.mjs](managed/transport.mjs) 组合 Managed Agents 客户端、会话操作、历史分页和事件流，并把 MCP 调用委托给本地 [mcp/service.mjs](mcp/service.mjs)。[projection.mjs](managed/projection.mjs) 把上游数据转换为工作台消息，[mcp.mjs](managed/mcp.mjs) 负责 MCP 白名单投影与错误码表；[mcp/](mcp/) 包含 settings 读写、Registry 客户端、纯转换、短标签/游标、静态 Doctor 和组合服务。
- [errors.mjs](errors.mjs) 统一错误类型、脱敏和对外错误码。输入大小限制与界面共用 [input-size.mjs](../shared/input-size.mjs)。

## 验证

```sh
mise run test:node
mise run client:test
```

默认的 `mise run test` 只运行 Web 界面测试与 Node 测试；原生桌面客户端 UI 测试需显式运行 `mise run client:test`。`mise run verify` 保持 Web-first，依次执行 check、test 与 build。

生命周期测试使用隔离的临时目录、真实子进程和模拟网关，不启动个人数据库。托管模式出错时在仓库根目录检查 `mise -E mini run mini status` 和 `mise -E mini run mini logs`。
