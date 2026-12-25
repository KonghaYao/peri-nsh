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
| `/api/info` | 返回 `cwd`、`version`、`instanceId`、`desktop`、`backend: "mini"` 和 `miniMode`。后者为 `managed`（含复用）或 `external`。 |
| `/api/list` | 可传 `cursor`，列出当前工作目录分区内的会话。 |
| `/api/prepare` | 新建可传 `title` 和 `model`，后者为至多 256 字节的提供方模型 ID。省略即用默认模型。重试新建时沿用 `Idempotency-Key` 请求头（13 位毫秒时间戳、连字符和小写 UUID）。恢复传 `sessionId`，不接受标题、模型或创建标识。两者均可传 `projectId`，格式与 `/api/git/clone` 一致，仅供 bridge 准备项目工作树，不转发给 Mini。返回 `{sessionId, model?}`，不返回 cwd。 |
| `/api/load` | 只传 `sessionId` 读取最新一页及活动回合。用返回的 `older` 或 `newer` 作为下一次的 `cursor`，读取相邻完整回合。消息按时间正序返回，消息中的 `turnId` 标识所属回合，用于翻页时对齐实时消息。没有该方向的游标即到边界。另可传 `{sessionId, taskTurn}` 精确读取一项分派，`taskTurn` 为 `turn_input_<UUID>`，与 `cursor` 互斥。返回 `sessionId`、`turnId`、`taskStatus` 和该回合的 `messages`，活动回合不暴露未完成的回复。 |
| `/api/search` | 传 `sessionId`、`query` 和从零开始的 `index`。按消息统计，不区分大小写。返回目标页、命中总数 `total`、实际序号 `index`、页内行号 `focus`。无结果时消息为空且 `focus = -1`。若仅工具预览外有匹配，会附上最多 180 个字符的 `excerpt`。 |
| `/api/contains` | 传 `sessionId` 和 `query`，返回 `sessionId` 和布尔值 `matched`，用于跨会话查找。 |
| `/api/export` | 传 `sessionId`，按需返回完整的消息投影，保留工具预览的长度上限。 |
| `/api/workspace` | 读取当前规范化工作目录对应的工作区快照。存在时返回 `{revision, workspace}`；无记录时返回 `{revision: "", workspace: null}`。 |
| `/api/templates` | `{}`。读取客户端随附的[项目模板](../template/README.md)，返回 `{templates: [{id, title, instructions, members: [{name, role, lead?}]}], problems?}`。错误模板单独列在 `problems` 字符串数组中。此操作不创建项目或会话，也不调用模型。 |
| `/api/workspace/save` | 传 `baseRevision` 和完整 `workspace`，返回新的 `{revision}`。`baseRevision` 不匹配时返回 HTTP 409 和 `code: "workspace_conflict"`，不覆盖他人写入。字段按 `shared/workspace.mjs` 校验并只保留白名单字段：workspace 序列化总上限 8 MiB、资料（sources）单独上限 3 MiB；请求体上限为 8 MiB + 64 KiB，足以容纳任何通过共享校验的 workspace 及外层字段。 |
| `/api/git/github` | `{}`。探测本机 `gh` 并运行固定参数 `gh repo list --limit 50 --json nameWithOwner,description,isPrivate,url`。返回 `{status:"ready",repos:[{nameWithOwner,description,isPrivate,url}]}`，或 HTTP 200 的 `{status:"unavailable",reason,message}`；`reason` 为 `gh_missing`、`gh_not_logged_in`、`gh_failed`、`gh_timeout`、`gh_output_limit` 或 `gh_bad_response`。不返回 stderr、账号或令牌。 |
| `/api/git/clone` | 传 `{projectId,url}`（`projectId` 为 `[A-Za-z0-9_-]{1,64}`，拒绝 `__proto__`/`constructor`/`prototype` 等保留键）。校验后异步启动克隆并立即返回当前状态 `{projectId,status,path?,error?,code?,url?,updatedAt}`，`status` 为 `queued`、`cloning`、`ready` 或 `failed`。同一项目首个请求在 await 前同步占位：同 URL（含 `.git` 及 SSH 默认端口等价）直接返回当前状态且不重复启动；活动期间请求不同 URL 返回 HTTP 409 `code: "clone_in_progress"`，不启动新任务、不影响旧任务，旧任务完成后再请求新 URL 才会开始。目标已是同一 URL 的仓库时直接返回 `ready`；目标冲突或为符号链接时返回 `failed`/`clone_conflict` 且不覆盖。非法参数返回 `400 invalid_input`；仓库根目录、workspace 目录或状态文件为符号链接/越界时返回 `409 git_target_unsafe`。 |
| `/api/git/status` | 可传 `{projectIds?: string[]}`，返回 `{states: Record<projectId, GitCloneState>}`；不传时返回当前 workspace 记录的全部状态。每个 `projectId` 同样限制为 `[A-Za-z0-9_-]{1,64}` 并拒绝原型保留键，最多 256 个；前端只为当前带 Git 绑定的项目查询状态。 |
| `/api/mcp` | `{}` 直接读取 Peri 全局 settings 中已持久化的 MCP 配置；`{sessionId, serverName?}` 不再读取在线运行态，固定返回 `403 mcp_session_unsupported`，不联系 Mini。 |
| `/api/mcp/settings` | 传 `localName`，只读受管插件的启用状态、加载策略和配置标签。 |
| `/api/mcp/configure` | 传 `localName`、`disabled`、`direct` 和 `configTag`，校验当前配置后保存策略。 |
| `/api/mcp/market/list` | 传可选 `q`、`cursor`、`source`（配置别名或规范化 URL），由 nsh 后端直接访问已配置的 Registry；空 `q` 不发送，短搜索在本地拒绝。 |
| `/api/mcp/market/detail` | 传 `name`、精确 `version`（拒绝 `latest`）和可选 `source`，由 nsh 后端读取 Registry 详情并转换受控安装计划。 |
| `/api/mcp/check` | 传可选 `localName`，只读检查受管全局实例是否有更新；不传时检查全部受管项。 |
| `/api/mcp/install` | 传 `name`、`version`、`localName`、`planTag` 和可选 `sessionId`，提交全局安装并返回收据。 |
| `/api/mcp/uninstall` | 传 `localName`、`entryTag` 和可选 `sessionId`，卸载全局受管条目并返回收据。 |
| `/api/mcp/update` | 传 `localName`、精确 `version`、`planTag` 和可选 `sessionId`，更新全局受管条目并返回收据。 |
| `/api/mcp/doctor` | 传可选 `localName`、`deep`，读取 MCP 诊断报告；`deep=true` 必须同时指定 `localName`。 |
| `/api/tasks/create` | 传 `from`、`to`、原始 `quest`、目标 `turn`、`text` 和布尔值 `wake`。支持可选布尔值 `askBack`、`review`，以及明确替换的同成员受阻子任务 `replaces`。两个回合标识都是完整的 `turn_input_<UUID>`。返回已保存的委派记录。 |
| `/api/tasks/list` | 返回 `{tasks, plans?}`，含路由、状态、可用的短摘要、父任务、回报关联和自主分派状态。 |
| `/api/tasks/cancel` | 传 `turn`，撤销排队任务或停止等待子项、已暂停、尚未送出或回执不明的验收。正在执行的回合请在对应会话中停止。 |
| `/api/tasks/resume` | 传 `turn` 重新验收暂停项。仅在用户明确放弃未确认建议时另传 `waive: workId`，状态或回合过期返回 409。 |
| `/api/tasks/read` | 传 `turn`，将该项新结果标为已读。 |
| `/api/send` | 传 `turnId`、`sessionId` 和非空 `text`，返回 NDJSON。按 Mini 持久化的 UTF-8 JSON 计算，含文本转义、角色和输入 UUID，最多 1 MiB。 |
| `/api/resume` | 传 `sessionId` 和历史中的活动 `turnId` 继续读取回合，不重复提交输入。若旧输入超过 Mini 的存储上限，网关仍按根消息的稳定 ID 归属回复与工具记录，无法还原已截断的正文。 |
| `/api/cancel` | 传 `sessionId` 和 `turnId` 请求取消。桥将对应的 Mini 回合 ID 作为 `turn_id` 交给网关核对，目标已变化时返回 409。结果以后续回合终态为准。 |
| `/api/permission` | 传 `sessionId`、`turnId`、`requestId` 和 `optionId`（`approve` 或 `deny`）。 |
| `/api/answer` | 传 `sessionId`、`turnId`、`requestId` 和 `action`。选择 `accept` 时带上按问题 ID 组织的 `content`，值为字符串或字符串数组。选择 `decline`、`cancel` 时省略 `content`。 |
| `/api/desktop` | 打开启动时指定的程序，不接受命令、路径或额外参数。 |

每次读取均核对工作台归属。历史游标绑定当前服务实例、会话和方向，重启后请重新打开会话。常规页以 64 个上游条目为目标，多读一个条目判断边界。跨页的单个超长回合会读完再返回。多帧条目触发 `items_scan_limit` 时，在同一位置缩小上游页重试一次。

搜索词去除首尾空白后须非空，原文长度不超过 4096。首次搜索在 Node 服务内读取官方条目和回合，索引消息正文、思考摘要、计划和工具内容。仅缓存可核对版本的空闲会话，每次命中前重查会话状态及版本。每个服务最多保留四份索引，总估算预算 16 MiB，60 秒过期。超额查询改为分批扫描，保留命中附近的回合，不缓存残缺索引。连接中断时取消上游请求。

`turnId` 使用 1 至 128 个 ASCII 字母、数字、下划线或连字符。不同会话可同时准备、发送或恢复。每个会话同时只允许一个 `prepare`、`send` 或 `resume`，同一会话发生冲突时返回 HTTP 409。带创建标识的 `prepare` 重试与已创建会话使用同一把锁。上传中的请求体不占用会话，读取历史、查看列表和 MCP 管理可照常进行。

每条流按换行分帧，处理 `done` 或 `error` 后结束。网络中断只会停止对应的本地读取，重新载入会话后可通过 `resume` 追赶。取消、审批和回答必须指向对应的回合，审批和回答还要匹配当前请求。旧客户端可省略 `sessionId`，因此同一 bridge 上同时活动的流必须使用不同的 `turnId`。指定了 `sessionId` 但与回合不符时返回 HTTP 409。

创建会话时取消发送会中止上游请求，Mini 已提交的会话仍保留。在当前窗口重试同一份未修改的草稿时复用创建标识。关闭 MCP 只读请求会中止对应的上游读取；MCP 写请求进入发送阶段后不会因客户端断开而取消，桥在回写响应前检查连接状态。

发送结果不明时，失败草稿保留原 `turnId` 和会话、完整输入的摘要。再次发送相同内容时 Mini 通过原键查找已有回执，已接受的回合返回带 `existing: true` 的 `session` 帧。更换会话、改动输入、收到明确拒绝（`INPUT_REJECTED`）或回合执行失败（`TURN_FAILED`）后再次发送会生成新键。停止请求失败时继续读取原回合，直到收到终态或超时。

桥按 UTF-8 字节增量读取 Mini 的 SSE，单帧含分隔符最多 4 MiB。单行同样受此上限约束。收到超限帧、无效 JSON 或错误的数据结构时，桥通过协议错误结束读取，避免把格式错误当作断线反复重连。

工作区快照按规范化工作目录保存在 `$XDG_CONFIG_HOME/peri-nsh/workspaces/<sha256(cwd)>.json`（默认 `~/.config/peri-nsh/workspaces/`），不写入 `--cwd` 项目目录。目录权限 0700（已存在目录也会在写入时收紧为 0700）、文件和临时文件 0600，先以独占方式写入临时文件再 rename 原子替换，失败时清理临时文件。保存的读-改-写由跨进程目录锁串行化，并核对 `baseRevision` 生成新 `revision`；冲突返回 409 `workspace_conflict`。损坏或结构无效的文件返回 500 `workspace_unreadable` 并附带原字节 `raw` 供客户端备份，服务端不会覆盖原文件。服务端已有记录时以后端为准，不读取旧数据覆盖。桌面端同样通过 bridge API 读写工作区；旧桌面 `process.dataDir/workspaces/` 快照与旧 Web `localStorage` 仅在服务端无记录时由客户端一次性导入（桌面快照优先于过期的 Storage/localStorage），成功后旧桌面快照归档为 `.migrated` 备份且不再重复导入、旧 Storage/localStorage 键移除；导入或保存失败时保留旧数据并提供导出恢复入口。

## 团队任务

`/api/info` 中的 `coordination: true` 表示 bridge 提供独立调度。旧服务仍使用原先的前台分派路径。任务接口沿用同一工作台的配对与实例验证。创建时核对首席、项目、成员和 Quest 的真实用户消息，投递前复核成员资格及工作目录。每个工作台都属于同一个本机用户，角色检查不提供多用户权限隔离。

[协调服务](coordination.mjs)以接收会话为单位调度。首席确认后先写入 `queued`，开始投递前改为 `submitting`。Mini 确认接收后进入 `active`，等待交互时显示 `waiting`。发送与回报使用各自稳定的输入键。服务重启时按会话和完整回合核对。未确认投递且 Mini 明确报告缺失时复用原键和原正文。已确认回合丢失时转为 `unknown` 并独立复查。工具造成的外部副作用没有全局恰好一次保证。

[本机调度记录](task-store.mjs)位于工作区快照旁的 `<快照文件名>.tasks.json`，文件权限 0600，大小上限 32 MiB。记录按原子替换写入。跨进程按接收人锁定投递，文件写锁只覆盖短事务。待发正文包含成员的项目说明或已授权回报，得到接收确认、明确失败或撤销后清除。服务端在读取记录失败时保留原文件，错误响应不回显存储正文。

自动唤醒只在确认单项任务时选择。只引用该回合的任务文字和最终可见答复，不附带思考、工具调用、附件或其他聊天。回报最多取任务开头 160 个字符和答复开头 24,000 个字符，完整内容仍可在成员会话中查看。没有可用正文时保留结果提醒，取消或失败不唤醒。回报使用首席的现有会话及其工具策略。汇总提示要求只总结，工具权限仍由模型运行环境控制。

### 单次自主分派

`/api/info` 的 `autonomous: true` 表明服务支持单次授权。在 CEO 会话的 `/api/send` 请求里增加 `autonomous` 字段，值为项目 ID。仅该次发送有效。客户端提交原始消息和附件，服务生成收件名单和角色指令。已有普通回合不能补授权。

[调度器](autonomous.mjs)在发送前写入本地授权快照，按 CEO 会话、回合、原始输入摘要和项目复核。计划只取相应回合的最终答复。[计划解析器](delegation-plan.mjs)校验完整的 `{"assignments":[{"to":"成员别名","task":"工作要求"}]}`。工具输出、引用、Markdown 片段、后续追问、验收和返工不能新建任务。整批任务和父项状态同一次写入。成员角色或项目配置变更时会再次核对授权。

`plans` 只返回发起会话、Quest、项目、状态和可选原因。状态从 `pending` 到 `dispatched`，原始任务及各级子项通过后，使用首条直接派单的 `returnId` 发送一次汇总。CEO 最终正文到达后标记 `completed`。计划或汇总失败时显示 `failed`，已经验收的子项仍可回看。单次授权记录包括成员名单、输入摘要和任务关联，不向前端返回原始指令和授权摘要。

### 自动协作

`/api/info` 中的 `taskReview: true` 表示支持下表的扩展。旧委派不会自动加入。任务主键始终是最初的 `turn`，返工更新 `workId`。追问、验收和回报各自绑定原任务，不能用作派单来源。只有接收人、项目、请求标识和回合匹配时才发送原生答复。

| 环节 | 处理方式 |
| --- | --- |
| `askBack` | [原生表单](managed/actions.mjs)只接受当前回合唯一的单字段 `ask_back`，选项须为空或约定的两项。直接上级返回 `{"answer":"…"}` 时按原请求标识送答。`{"manual":true}`、循环追问、答复无法识别或持续送达失败时转人工。 |
| `children` | [验收逻辑](task-review.mjs)逐条统计分派建议，另行核对已确认子项。只有所有有效子项的 `verdict` 均为 `passed` 且没有待确认建议时才提交验收。失败或取消的子项仅在显式指定 `replaces` 后退出依赖集合。 |
| `reviewing` | 发送原任务、最新可见交付及直接子项的验收摘要与证据。只解析该验收回合的最终正文。`{"decision":"pass","evidence":"…","summary":"…"}` 才能通过。`{"decision":"rework","reason":"…"}` 让原成员返工。 |
| `paused` | 材料过长、缺少正文、格式错误、验收失败或达到退回上限时等待用户。第四次连续退回或两次连续退回且交付正文哈希未变时暂停。手动重验重置连续计数，保留累计返工次数。 |

[追问与验收](task-exchange.mjs)使用上级已有会话，沿用其模型上下文和工具策略。提示要求只答复或验收，未禁用会话工具。服务不会代答普通表单或批准权限。待发消息确认后清除，本机调度记录还保留最新追问、关联回合、短标题、证据、结论和原因。该记录与 Mini 的会话历史均可能含项目敏感内容。

## Git 克隆与 GitHub 仓库列表

Git 绑定是项目记录中的可选字段 `projects[].git = {url}`，由 `shared/git-url.mjs` 在前后端共享校验：只接受 `https://host/owner/repo[.git]`、`ssh://git@host/...` 和 `git@host:owner/repo[.git]`；拒绝 `file://`、`ext::`、带用户名/密码的地址、查询参数/片段、空白/控制字符、以 `-` 开头和超过 2048 字符的地址。校验通过后按小写主机名、去尾部斜杠规范化；凭据从不保存或回显。旧项目没有 `git` 字段仍保持合法，workspace 版本不变。

### 目录、状态与生命周期

- 克隆根目录由 `--repos-dir` 指定，默认 `$XDG_DATA_HOME/peri-nsh/repos`（未设置 `XDG_DATA_HOME` 时为 `~/.local/share/peri-nsh/repos`）；实际仓库目录为 `<reposDir>/<sha256(realpath cwd)>/<projectId>/<repoName>`。`repoName` 从 URL 最后一段派生并去掉 `.git`，只允许单段安全字符，拒绝 `.`、`..`、路径分隔符和控制字符。`--cwd` 目录不会被写入。仓库根目录、workspace 目录和 `git-state.json` 不得是符号链接或指向仓库根目录之外；检测到异常时拒绝并返回 `git_target_unsafe`，不会写入外部目录。
- 克隆状态保存在 `<reposDir>/<workspaceHash>/git-state.json`（目录 0700、文件 0600、`writeAtomic` 原子替换），结构为 `{version:1, projects:{<projectId>:{status,path?,error?,code?,url?,updatedAt}}}`。它不写入 workspace 快照，也不改变 `workspace/save` 的 `revision`；两种存储可以独立写入。写入使用 `bridge/file-store.mjs` 的跨进程目录锁，并在持锁时读取磁盘状态、按项目 `updatedAt` 合并后再原子替换，因此不同 bridge 实例克隆不同项目时不会互相覆盖状态。多个实例同时操作同一 project/workspace 时仍无法完全避免竞争，建议同一 workspace 只运行一个 bridge 实例或避免并发操作同一项目。
- `POST /api/git/clone` 先校验参数并同步占位，再检查目标并写入 `queued` 状态后立即返回；后台任务转为 `cloning`，退出码 0 且临时目录完整后 `rename` 到最终路径并变为 `ready`，任何错误、超时或中断都落为 `failed`，不会留下悬挂的 `cloning`。同一项目同时只允许一个任务（同 URL 幂等返回当前状态，不同 URL 返回 409 `clone_in_progress`），不同项目可并行。Git 路由不占用会话的执行锁。
- 克隆在项目目录内以 `.clone-<random>` 临时目录进行，同一文件系统内成功后 `rename` 到 `<repoName>`；失败、超时、取消或桥关闭时只清理本次创建的临时目录，绝不删除已有最终目录。目标已存在为符号链接、非目录、非 Git 仓库或 remote 不匹配时返回 `failed`/`clone_conflict` 并保留用户文件；若目标已是同一 URL 的仓库（`.git` 存在且 `remote.origin.url` 规范化后匹配，忽略 `.git` 后缀与 SSH 默认端口 22）则幂等返回 `ready`。Lstat 与 rename 之间仍存在极窄的并发窗口（POSIX rename 可替换该瞬间出现的空目录），不会主动删除最终路径。
- bridge 重启后，原 `queued`/`cloning` 记录恢复为 `failed`/`clone_interrupted` 并可重试；`ready` 记录在目录或 `.git` 丢失时降级为 `failed`/`clone_missing`（启动和 `/api/git/status` 都会校验）。状态文件损坏时按空记录启动，不覆盖原文件，下一次状态变化时重新原子写入。
- 清除项目 Git 绑定或移除项目不会删除中心克隆、已有工作树或状态记录。`/api/git/status` 只返回当前 workspace（按 `realpath --cwd` 哈希隔离）的状态；前端只查询当前带 Git 绑定项目的 id，并在展示前核对 `state.url` 与当前绑定，避免将旧克隆显示为已就绪。

### 项目会话工作树

- 仅托管 Mini（含复用）支持。在 `/api/prepare` 中，bridge 按 `projectId` 查当前工作区快照的 `git.url`，与中心克隆的 `ready` 状态和仓库 origin 核对。外接 Mini、无法确认工作目录、项目无绑定、克隆未就绪、中心仓库尚无 HEAD 提交或地址不匹配时，继续原 prepare 流程。消息不附带本机仓库路径。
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

“MCP 插件”页面通过 nsh 的 Node 后端管理本机 Peri 全局配置、查询 Registry。浏览市场、安装和配置都不需要 Mini 提供 `/v1/peri/mcp`。这些操作不会启动 `npx`、执行 shell 命令或探测 MCP 服务。**安装成功只表示配置已保存。**

**保存后请新建聊天。** 读取同一份配置的本地托管 Mini 在新会话中加载已启用的插件。首次连接时 Mini 可能需要下载并运行第三方 npm 包，或连接配置中的远程服务。请先核对来源、包名、版本和目标地址。旧会话保留原先加载的工具，即使已停用或卸载插件，也可能继续调用。外接 Mini 需在对应主机另行配置，bridge 不会向它同步本机设置或凭据。

在新聊天里明确要求使用某个插件执行任务，展开工具卡核对实际工具、参数、结果或失败原因。Mini 先报告 `ToolInvoke` 或 `ExecuteExtraTool`、再报告实际 MCP 工具时，实时事件和历史回放按同一次调用合并。仅凭模型提交的工具名无法确认调用成功。

### 配置来源与布局

服务启动时按以下优先级选定配置来源。HTTP 请求无法指定文件路径。

1. 服务端编程调用传入的 `startBridge({ mcpSettingsFile })`。
2. 非空的 `PERI_SWARM_SETTINGS_JSON`。只在内存中读取，始终返回 `writable=false`。此值可能包含秘密，不记录、不转储、不写入错误原因。
3. 绝对路径 `PERI_NSH_MCP_SETTINGS_PATH`。相对路径、控制字符或指向目录的路径会导致启动失败。此变量只指定 bridge 的读写目标，使用自定义文件时需确认 Mini 也读取该配置。
4. 默认的 `$HOME/.peri/settings.json`，不使用 `XDG_CONFIG_HOME`。

文件不存在时返回空配置。只有父目录存在、归当前用户所有且可写时，首次写入才会创建权限为 0600 的文件。bridge 不自动创建 `~/.peri`。已有符号链接解析到目标读写，保留链接本身。目标非常规文件、父目录异常、解析或结构校验失败、文件超过 8 MiB 时返回 `503 mcp_config_unavailable`。内存注入、属主不符、文件或父目录不可写时返回 `writable=false`，写请求返回 `403 mcp_config_read_only`。

根和存在的 `config` 必须是对象。重复 JSON 键、丢失精度的整数、语法错误或非对象结构都会被拒绝。未知字段和 `$schema` 原样保留。

- `config.mcpServers` 和顶层 `mcpServers` 都是名称到配置对象的映射。嵌套映射优先，两者并存时只读写嵌套映射，保留被遮蔽的顶层映射。
- 只有顶层映射时读取顶层，首次实际写入时把全部条目迁入 `config.mcpServers` 并删除顶层键。
- 都没有时读取空映射，安装时创建嵌套映射。卸载最后一个条目后保留空对象，避免恢复被遮蔽的配置。

### 市场来源与代理

`config.mcpRegistries` 缺失或为空时，bridge 仅在内存中提供两个来源，按表中顺序选择默认项。

| 来源别名 | 基址 |
| --- | --- |
| `peri-market` | `https://mcp-market.netlify.app` |
| `MCP Registry` | `https://registry.modelcontextprotocol.io` |

非空的 `config.mcpRegistries` 是别名到 `{url, disabled?}` 的映射，会完全替换默认列表。按规范化基址去重，同址条目中禁用优先。无效来源会使市场请求返回 `503 mcp_config_unavailable`，全部禁用返回 `503 mcp_market_disabled`。

列表和详情请求的 `source` 可指定已启用的别名或规范化基址。省略时选第一个启用项。每次只查选定的来源，失败后由用户手动切换。启用多个来源时，`/api/mcp` 和 `/api/mcp/market/list` 返回 `sources` 数组，每项含 `source` 和 `sourceAlias`。前者只读本机配置，首选市场离线时也能切换来源。切换后请重新搜索，并使用同一来源请求详情。面板不提供来源增删改。

Registry 请求默认直连。在支持 `proxyEnv` 的 Node 版本上，只有启动 bridge 时显式设置 `NODE_USE_ENV_PROXY=1`，非回环 HTTPS 请求才使用 Node 的环境代理设置，如 `HTTPS_PROXY` 和 `NO_PROXY`。回环请求始终直连。此规则只描述 bridge 的市场请求，Mini 运行插件及 npm 下载包时使用各自的网络配置。

### 写入安全与并发

1. 按规范化目标路径在进程内排队，再获取跨进程目录锁。锁目录权限为 0700，位于用户运行时目录或按 UID 隔离的临时目录，不写入 `~/.peri`。超时返回 `409 mcp_write_busy`。
2. 加锁后重读原始字节与 `stat`，在内存中应用变更，校验名称、布局、目标条目、结构和 8 MiB 上限。
3. 在同目录独占创建 0600 临时文件，保留已有文件权限位，写入后 `fsync`。提交前再次逐字节比较目标内容，发现变化就清理临时文件并返回 `409 mcp_config_conflict`。
4. 通过比较后用 `rename` 原子替换，同步目录并回读确认。替换前失败不修改原文件。替换后无法确认时返回 `504 mcp_write_outcome_unknown`，请重新读取配置确认结果。bridge 不自动回滚、重试或备份含秘密的整份 settings。

Peri Rust 宿主与 bridge 不共享写锁。与官方 TUI 同时写入时，在比较与替换之间仍可能发生覆盖。回滚 nsh 代码不会撤销已保存的 Peri 全局配置。错误响应不含本机路径、原始内容、解析位置或操作系统错误正文。

### 安装转换与安全策略

先按数组顺序寻找 npm + stdio 包，再寻找 `streamable-http` 远程服务。只接受精确版本，拒绝 `latest`。允许 `active` 和附带警告的 `deprecated`，拒绝 `deleted`、未知或缺失的生命周期状态。

- npm 候选须使用 `registryType: "npm"` 和 stdio，包名合法，版本与详情一致，无 `fileSha256` 和包参数。运行时可省略或指定 `npx`，运行时参数只允许 `-y` 或 `--yes`。Registry 基址要求 HTTPS 或回环 HTTP。写入 `command: "npx"`、固定参数 `["-y", "--registry=<基址>", "<包>@<版本>"]` 和 `x-registry`。
- `streamable-http` 地址要求 HTTPS 或回环 HTTP，拒绝用户信息、查询参数和片段。只写入 `url` 和 `x-registry`。
- 不安装需要必填环境变量、秘密或请求头的候选，可选输入直接忽略。安装不生成 `env`、`headers` 或 `inputs`。更新只替换安装字段和 `x-registry`，保留原有启用状态、加载策略、订阅、事件、工作区策略、未知字段和本地 `env`、`headers`。安装方式在 npm 和 HTTP 间变化时返回 `409 mcp_install_method_changed`。
- 展示用 `plan` 包含 `kind`、`transport`、`targetDisplay`、`identifier`、`registryBaseUrl`、`version`、`runtimeHint`、`warnings` 等只读字段。管理接口不回显原始 Registry 对象或凭据。

### Registry 客户端与短句柄

客户端仅向选定基址发起固定路径的匿名 GET 请求。列表使用 `/v0.1/servers?version=latest&limit=30`，按需附加 `search` 和 `cursor`。详情和检查更新使用 `/v0.1/servers/{name}/versions/{version}`，名称和版本分别编码，检查更新时版本为 `latest`。

总超时 15 秒，连接超时 5 秒。固定使用 `User-Agent: peri-mcp-registry/0.1`，不发送 Authorization、Cookie 或 Referer。仅接受未压缩的 UTF-8 JSON，边读边计数，上限 2 MiB。禁止跟随 3xx 跳转，也不根据响应中的 URL 发起下一次请求。上游错误正文不转发。

| 上游情况 | 返回给客户端 |
| --- | --- |
| 400、405 或 422 | `400 invalid_input` |
| 404 | `404 mcp_market_not_found` |
| 429 | `429 mcp_market_rate_limited`，将 `Retry-After` 限制在 0 至 300 秒内，写入响应头和正文 |
| 401、403、5xx 或连接失败 | `502 mcp_market_unavailable` |
| 跳转、格式非法、超限 | `502 mcp_market_bad_response` |
| 超时 | `504 mcp_market_timeout` |

- `mc1.` 游标使用 16 字节随机值，绑定来源和规范化搜索词。上游游标只存于服务端，10 分钟过期。过期、淘汰或跨来源、跨搜索词复用返回 `400 invalid_input`。
- `mp1.` 计划标签绑定来源、目录名称、精确版本、生成配置和操作类型。更新还绑定 `localName` 和当前条目指纹。计划快照保存 30 分钟，失效返回 `409 mcp_plan_changed`。
- `me1.` 标签绑定 `localName`、完整条目指纹和操作。配置用的 `configTag` 与卸载用的 `entryTag` 不能互换。条目已变化或标签不匹配时返回 `409 mcp_config_conflict`，需重新读取。

服务端对计划与条目标签使用实例级随机 HMAC-SHA256 密钥和恒定时间比较。游标与计划快照均保存在有界内存中。进程重启后需重新获取游标和标签。

### HTTP 接口

以下接口使用 POST 和 JSON 请求体，在聊天进行时也能使用。断开连接会中止只读请求的上游查询，写请求继续执行。重连后应重新读取已安装列表或配置来确认结果。

| 接口 | 请求体 | 行为 |
| --- | --- | --- |
| `/api/mcp` | `{}` | 返回 `{writable, servers, sources?}`。带 `sessionId` 的旧式会话查询返回 `403 mcp_session_unsupported`。 |
| `/api/mcp/market/list` | `{q?, cursor?, source?}` | 返回 `{source, sourceAlias?, sources?, items, nextCursor?}`。搜索词可为空，非空时去掉首尾空白后至少 3 个 Unicode 码点，否则在本地拒绝。 |
| `/api/mcp/market/detail` | `{name, version, source?}` | 查精确版本。可安装时 `install` 含 `allowed=true`、`suggestedName`、`planTag` 和 `plan`。不可安装时仍返回 200，含 `allowed=false` 和 `reason`。 |
| `/api/mcp/install` | `{name, version, localName, planTag, sessionId?}` | 验证计划及来源仍启用，不接受自定义来源和命令。同名同计划返回 `already_installed`，内容不同返回 `409 mcp_name_conflict`。 |
| `/api/mcp/settings` | `{localName}` | 读取受管插件的 `{name, disabled, direct, configTag}`。 |
| `/api/mcp/configure` | `{localName, disabled, direct, configTag}` | 提交两个布尔值和读取到的标签。返回保存后的 `{name, disabled, direct, configTag}`，值未变化时不写文件。 |
| `/api/mcp/check` | `{localName?}` | 返回 `{observedAt, items}`，省略名称时检查全部受管条目。 |
| `/api/mcp/update` | `{localName, version, planTag, sessionId?}` | 提交检查更新返回的计划。同版本且安装指纹相同时返回 `already_up_to_date`。 |
| `/api/mcp/uninstall` | `{localName, entryTag, sessionId?}` | 使用已安装列表中的标签删除受管条目。条目已不存在时返回 `already_absent`。 |
| `/api/mcp/doctor` | `{localName?, deep?}` | 只读静态诊断，仅提供后端 API。`deep=true` 必须指定 `localName`。 |

**已安装列表。** `servers` 每项包含 `{name, transport, disabled, registry?, canUninstall, entryTag?}`。按 `url`、`command` 识别 `streamable-http`、`stdio`，未知形状也列出。只有合法名称且具有可解析 `x-registry` 的条目才返回 `canUninstall=true` 和 `entryTag`。面板不查询每个会话的在线工具、资源或连接状态。

**配置插件。** `disabled=true` 表示停用。启用时默认 `direct=false`，模型先按需查找工具。`direct=true` 会在每轮直接提供该插件的全部工具，消耗更多上下文。这个开关只改变工具加载方式，不授予额外执行权限。保存时仅修改变化的字段，`defer_loading` 取 `direct` 的反值，已有 `deferLoading` 拼写时沿用原键。启动配置不符合受管规则、系统或动态插件、同时含两种拼写的条目会返回 `409 mcp_custom_policy`，请在 Peri 设置中处理。

**检查更新。** 指定插件时直接返回该项的 Registry 错误。检查全部时最多并发 3 项，默认总时限 20 秒。来源缺失或停用、请求失败或策略不允许时，单项标为 `unavailable` 并提供 `reason`。即使版本相同，安装指纹不同也会返回 `update_available` 和 `installChanged=true`。`observedAt` 与 `checkedAt` 使用同一 UTC ISO 时间。

**写入回执。** 安装、更新和卸载返回 `config`（`committed` 或 `unchanged`）、`outcome`、`name`、`appliesTo="new_host_assemblies"`、`runtime.status="skipped"` 和 `runtime.reason`，还可能包含 `fromVersion`、`toVersion`。即使提交旧版 `sessionId` 也不会热更新已有会话。`configure` 直接返回最新配置和标签。

**静态诊断。** 检查配置可读性、名称、安装方式、受管元数据、来源和启动参数或 URL。禁用项标为 `skip`，手工项为 `warn`，受管问题为 `fail`。本地认证配置只提示存在，不显示键值。连通性为 `unknown`，不发起网络探测。`deep=true` 仍返回 200，并增加 `mode="deep"`、`status="unknown"`、`blocking=false` 节点说明暂不支持宿主深度诊断。节点最多 256 个，深度最多 8 层。

`localName` 限 1 到 4096 个 ASCII 字母、数字、下划线或连字符。保留名 `peri`、`workspace`、`web`、`artifact`、`cron`、`monitor`、`workflow`、`kanban` 不区分大小写。前后端共用 `shared/mcp-limits.mjs` 的字段上限。

管理响应由 `bridge/managed/mcp.mjs` 按白名单投影，错误只暴露 `{error, code?, retryAfter?}`。常见错误还包括 `400 invalid_input`、`404 mcp_server_not_found`、`422 mcp_not_registry_managed` 和 `422 mcp_not_installable`。旧版 `mcp_mini_*` 错误码仅为兼容保留。

默认测试使用临时目录、合成配置和 `tests/node/mcp-fixture.mjs` 的回环 Registry，不读取真实用户设置或依赖公网。管理接口测试检查对 Mini 的 `/v1/peri/mcp/*` 调用次数为零。`tests/node/mcp-chat.test.mjs` 覆盖工具名称解析、参数、成功与失败结果在实时事件和历史回放中的一致性。

## 代码入口

- [server.mjs](server.mjs) 组装服务和命令行入口。[mini.mjs](mini.mjs) 管理 Mini 进程与连接。
- [http/](http/) 负责请求校验、静态文件、按会话预留执行权和按回合路由控制请求。
- [managed/transport.mjs](managed/transport.mjs) 组合 Managed Agents 客户端、会话操作、历史分页和事件流，并把 MCP 调用委托给本地 [mcp/service.mjs](mcp/service.mjs)。[projection.mjs](managed/projection.mjs) 把上游数据转换为工作台消息，[mcp.mjs](managed/mcp.mjs) 负责 MCP 白名单投影与错误码表；[mcp/](mcp/) 包含 settings 读写、Registry 客户端、纯转换、短标签/游标、静态 Doctor 和组合服务。
- [errors.mjs](errors.mjs) 统一错误类型、脱敏和对外错误码。输入大小限制与界面共用 [input-size.mjs](../shared/input-size.mjs)。

## 验证

```sh
mise run test:node
mise run client:test
```

默认的 `mise run test` 只运行 Web 界面测试与 Node 测试；原生桌面客户端 UI 测试需显式运行 `mise run client:test`。`mise run verify` 保持 Web-first，依次执行 check、test 与 build。

生命周期测试使用隔离的临时目录、真实子进程和模拟网关，不启动个人数据库。托管模式出错时在仓库根目录检查 `mise -E mini run mini status` 和 `mise -E mini run mini logs`。
