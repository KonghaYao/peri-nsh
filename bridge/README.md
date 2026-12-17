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

终端启动输出会打印带一次性 token 的自动进入地址 `http://127.0.0.1:<port>/?token=<token>`。前端读取 URL 中的 token 后会立即从地址栏清除该参数；服务端仅在带同源网页成功配对并返回 `X-Peri-Web-Session` 时消费 token，非法、失败或断连请求不会消耗 token，同一 token 二次使用返回 401。失败后可重新打开终端打印的 URL（若 token 仍有效）或手动输入配对码；成功配对后需重启 bridge 获取新 token。`npm run dev` 仅为 UI 预览，无 bridge API，不支持自动进入。网页手动配对默认打开 `http://127.0.0.1:49168/`。`client:dev` 启动器优先使用完整桌面包里的原生程序。源码版在客户端目录运行 PATH 中的 NSH 0.9.0。macOS 打包目录中的 `Peri.command` 会验签并启动服务和应用。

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
| `--port PORT` | 选择工作台端口，0 表示自动选择。 |
| `--offline` | 仅供托管模式兼容旧命令。Mini 始终使用预装依赖。要让 mise 离线运行，另设 `MISE_OFFLINE=1`。它不是 MCP Market 网络开关；Market 是否可用由 Mini 配置决定，真正无网时仍可读取全局 MCP 配置和卸载。 |
| `--dist DIR` | 网页资源目录，默认 `.nsh/out/Peri/`。只指定可信的打包产物。 |
| `--desktop EXE` | 在 `bridge/server.mjs` 启动时固定桌面程序，网页只能请求打开该程序。 |
| `--launch` | 搭配 `--desktop` 在服务就绪后启动桌面端，退出时关闭服务。 |

服务按规范化工作目录的 SHA-256 值过滤会话，并核对会话标识和元数据。新建会话使用 Mini 的 `environment.type = "none"`。**`--cwd` 只标识工作台分区，不会挂载或同步本机项目文件。** 实际文件和命令执行位置由 Mini 管理。不同分区的会话无法通过本机接口交叉读取或写入。

## 本机接口

统一使用 POST 和 `Content-Type: application/json`。无参数时传 `{}`。所有 API 首次配对都要提供 `Authorization: Bearer <本次配对码>`，包括 `/api/info`；启动输出的一次性 launch token 仅可用于同源网页首次成功 `POST /api/info` 配对，前端读取后立即从地址栏清除该参数，服务端只有通过校验并实际返回 `X-Peri-Web-Session` 时才失效，失败、非法或断连请求不会消耗 token，再次使用返回 401。网页还须来自本机服务同源并发送 `X-Peri-Client: nsh-1`。网页配对成功后，`/api/info` 在 `X-Peri-Web-Session` 响应头返回本次启动专用的 Web 令牌。后续网页请求可把它用作 Bearer 凭据，原生请求继续使用配对码。网页仅在当前标签页的 `sessionStorage` 暂存令牌，不保存原配对码。

先请求 `/api/info` 核对工作目录，后续请求携带 `X-Peri-Instance: <instanceId>`。服务重启会更换实例标识。HTTP 409 表示请求冲突或绑定过期，先核对服务和会话，不要自动重发草稿或审批。

| 路径 | 请求与结果 |
| --- | --- |
| `/api/info` | 返回 `cwd`、`version`、`instanceId`、`desktop`、`dotSessionId`、`backend: "mini"` 和 `miniMode`。后者为 `managed`（含复用）或 `external`。 |
| `/api/list` | 可传 `cursor`，列出当前工作目录分区内的会话。每页重新核对并返回 `dotSessionId`。 |
| `/api/prepare` | 新建可传 `title` 和 `model`，后者为至多 256 字节的提供方模型 ID。省略即用默认模型。重试新建时沿用 `Idempotency-Key` 请求头（13 位毫秒时间戳、连字符和小写 UUID）。恢复会话只传 `sessionId`。 |
| `/api/load` | 只传 `sessionId` 读取最新一页及活动回合。用返回的 `older` 或 `newer` 作为下一次的 `cursor`，读取相邻完整回合。消息按时间正序返回，消息中的 `turnId` 标识所属回合，用于翻页时对齐实时消息。没有该方向的游标即到边界。 |
| `/api/search` | 传 `sessionId`、`query` 和从零开始的 `index`。按消息统计，不区分大小写。返回目标页、命中总数 `total`、实际序号 `index`、页内行号 `focus`。无结果时消息为空且 `focus = -1`。若仅工具预览外有匹配，会附上最多 180 个字符的 `excerpt`。 |
| `/api/contains` | 传 `sessionId` 和 `query`，返回 `sessionId` 和布尔值 `matched`，用于跨会话查找。 |
| `/api/export` | 传 `sessionId`，按需返回完整的消息投影，保留工具预览的长度上限。 |
| `/api/dot` | 获取当前分区的 dot 会话。首次打开时创建，已有会话失效时重新创建并标记 `recovered`。 |
| `/api/workspace` | 读取当前规范化工作目录对应的工作区快照。存在时返回 `{revision, workspace}`；无记录时返回 `{revision: "", workspace: null}`。 |
| `/api/workspace/save` | 传 `baseRevision` 和完整 `workspace`，返回新的 `{revision}`。`baseRevision` 不匹配时返回 HTTP 409 和 `code: "workspace_conflict"`，不覆盖他人写入。字段按 `shared/workspace.mjs` 校验并只保留白名单字段：workspace 序列化总上限 8 MiB、资料（sources）单独上限 3 MiB；请求体上限为 8 MiB + 64 KiB，足以容纳任何通过共享校验的 workspace 及外层字段。 |
| `/api/mcp` | `{}` 读取 Mini 全局已持久 MCP 配置；`{sessionId, serverName?}` 读取该会话的在线运行时摘要或指定服务详情。 |
| `/api/mcp/market/list` | 传可选 `q`、`cursor`，经 Mini 读取 MCP Market 列表。空 `q` 不发送。 |
| `/api/mcp/market/detail` | 传 `name` 和精确 `version`（拒绝 `latest`）读取 Market 详情及受控安装计划。 |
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

## MCP 管理契约与安全边界

Peri 官方部署的 MCP Registry 是 **Peri MCP Market**：显示别名 `peri-market`，规范化基址 `https://mcp-market.netlify.app`（API 路径 `/v0.1`）。默认来源由 Mini 的 `effective_mcp_registries` 决定：配置缺失或为空时使用内置 `peri-market`，非空时完全按 Mini 配置并尊重禁用项。`official` / `https://registry.modelcontextprotocol.io` 不是 nsh 的默认来源。nsh 不直连 Registry，不接收请求中的任意 registry URL，也不硬编码其他默认来源；所有 Market 请求都经本机 Mini 转发并由其返回 `source`（规范化基址）与可选 `sourceAlias`（默认显示 `peri-market`）。

**真实 Mini 尚未实现 `/v1/peri/mcp` 路由；本仓库目前通过 mock/fixture 契约验证以下行为。** 端点分为两类：

- `mini-mcp-v1` 已定义端点：`GET /v1/peri/mcp/installed`、`GET /v1/peri/mcp/sessions/{logicalId}`、`GET /v1/peri/mcp/market/servers`、`GET /v1/peri/mcp/market/detail`、`POST /v1/peri/mcp/install`、`POST /v1/peri/mcp/uninstall`。
- nsh 提议扩展端点（需 Mini 新增实现，当前仅 mock 契约验证）：`GET /v1/peri/mcp/check`、`POST /v1/peri/mcp/update`、`GET /v1/peri/mcp/doctor`，以及 `installed`/`market` 响应中的可选 `sourceAlias`、`title`、`plan`、`warnings` 与 npm/stdio 候选扩展。

桥对 MCP 的全部出站请求复用固定本机 loopback origin、服务端 Bearer、`x-peri-swarm-expect: 1`、响应 `x-peri-swarm-contract: 1` 和 JSON content-type 校验、`redirect: 'error'` 与 25 秒超时。请求参数只进入经过校验的 JSON body 或 `URLSearchParams`，绝不拼入命令、headers、环境变量或凭据。所有响应严格按白名单投影：丢弃未知字段，清理控制字符并截断字符串，过滤 `headers`/`env`/凭据/原始 ACP/Acp schema；`endpoint` 仅保留脱敏 origin，`registryBaseUrl` 去除凭据、查询和片段。上游错误正文从不转发给客户端。

- `/api/mcp`：`{}` 调用 `GET /installed`，返回 `{writable, servers:[{name,transport,disabled,registry?,canUninstall,entryTag?}]}`，`registry` 归一化为 `{source, sourceAlias?, name, version}`。`{sessionId, serverName?}` 先用受管会话接口核对工作目录分区、会话前缀和 metadata，得到并核对 `logicalId` 后再调用 `GET /sessions/{logicalId}`；无 `serverName` 返回 `{logicalId,initPhase,servers,truncated}`，有 `serverName` 返回 `{logicalId,initPhase,server}` 详情。不归属当前工作区返回 `409 PERI_SCOPE`，且不会发出 MCP 请求。
- `/api/mcp/market/list`：`q` 可为空，空 `q` 不发送；短搜索由 Mini 返回 `400 invalid_input`。返回 `{source, sourceAlias?, items:[{name,version,description,status,title?}], nextCursor?}`；`status` 来自 Registry 的 `_meta` official 状态。
- `/api/mcp/market/detail`：必须提供精确 `version`，`latest` 和含空白/控制字符的版本在桥入口即拒绝。支持无需凭据公网 HTTPS Streamable HTTP 与 npm/stdio 候选；`install` 白名单包含 `allowed`、`reason`、`suggestedName`、`transport`、`targetDisplay`、`planTag`、`kind`、`warnings` 和 `plan`。`McpInstallPlan` 只展示 `{kind, registryType?, transport, registryBaseUrl?, identifier?, version?, runtimeHint?, targetDisplay, warnings?}`：其中 `identifier` 与 `targetDisplay` 是只读展示字段（HTTP URL 或 npm `npx ...` 命令预览），不是由 nsh 执行的配置/命令；nsh 不接收或发送配置 `command`/argv/`headers`/`env`/凭据。`registryBaseUrl`、URL 形态的 `identifier` 与 `targetDisplay` 中出现的 URL 一律移除 userinfo、query 和 fragment（与 `endpoint`/`registryBaseUrl` 脱敏一致）。`allowed=true` 时额外校验用户范围：HTTP 仅允许 HTTPS `streamable-http`，npm 仅允许 `stdio`；拒绝明文 `http://`、带凭据或 query/fragment 的 URL、不支持的 transport（包括上游 Registry 不支持的 SSE；上游仅转换 `streamable-http` remote 与 npm/stdio package）以及顶层 `kind`/`transport`/`plan` 不一致。npm/stdio 仅展示安装计划与安全提示；**nsh 不执行命令或 npm，也不直接读写 `~/.peri/settings.json` 或调用 peri CLI**，转换、写盘与合并全部由 Mini 受控完成。`allowed=true` 时要求非空 `suggestedName` 与 `planTag`。
- 名称校验：`localName` 与 Peri 配置权威 `validate_global_mcp_instance_name` 对齐——非空、ASCII 字母数字/下划线/连字符、无 64 字符上限，并拒绝不区分 ASCII 大小写的 Peri 保留名（`peri`、`workspace`、`web`、`artifact`、`cron`、`monitor`、`workflow`、`kanban`）；UI 使用同一规则校验建议名与本机名称输入。
- `/api/mcp/install`：仅提交 `{name, version, localName, planTag, logicalId?}`。提供 `sessionId` 时先做 scoped 校验并转为 `logicalId`；校验失败不会发送写请求。返回收据 `{config:"committed"|"unchanged", outcome:"installed"|"already_installed", name, appliesTo:"new_host_assemblies", runtime:{status, logicalId?, reason?, result?}, fromVersion?, toVersion?}`；桥不重试、不改写收据。收据严格校验组合：`committed` 只能配 `installed`/`removed`/`updated`，`unchanged` 只能配 `already_installed`/`already_absent`/`already_up_to_date` 且 `runtime.status` 必须为 `skipped`；不一致组合按坏响应拒绝。
- `/api/mcp/uninstall`：仅提交 `{localName, entryTag, logicalId?}`，outcome 只允许 `removed`/`already_absent`。
- `/api/mcp/update`（nsh 提议扩展）：仅提交 `{localName, version, planTag, logicalId?}`；outcome 只允许 `updated`/`already_up_to_date`，校验 `fromVersion`/`toVersion`。仅全局 Registry 受管项可更新；同版本同计划幂等返回 `unchanged`/`already_up_to_date`，不写盘、不触发 reconcile；安装方式变化返回 `409 mcp_install_method_changed`，计划过期 `409 mcp_plan_changed`，手动项返回 `422 mcp_not_registry_managed`。
- `/api/mcp/check`（nsh 提议扩展）：只读，`{localName?}`；返回 `{observedAt, items:[{localName, registry, status, latestVersion?, planTag?, plan?, reason?, installChanged?, installMethodChanged?, checkedAt?}]}`。`update_available` 必须携带 `latestVersion`、`planTag` 与可安全更新的 `plan`；单项失败可为 `unavailable` 而不使整体失败；非受管项 `422 mcp_not_registry_managed`，不存在 `404 mcp_server_not_found`。
- `/api/mcp/doctor`（nsh 提议扩展）：只读，`{localName?, deep?}`；`deep=true` 且无 `localName` 返回 `400 invalid_input`。返回 `{mode, observedAt, roots}`，`DiagnosticNode` 严格递归白名单投影（`id`、`instance`、`scope`、`transport`、`status`、`blocking`、`message`、`remediation`、`observedAt`、`mode`、`children`），限制深度不超过 8、节点数不超过 256，丢弃未知字段与可能含秘密的额外结构。静态模式默认不产生网络副作用；深度探测仅针对选定服务并输出安全摘要。

MCP 路由不占用聊天前台回合槽位，也不受其阻塞；只读路由支持客户端离开时中止上游，写路由（install/uninstall/update）不随响应连接关闭而中止。错误响应仅暴露白名单 `{error, code?, retryAfter?}`：`400 invalid_input`；`403 mcp_config_read_only`/`mcp_session_unsupported`；`404 unknown_agent`/`mcp_server_not_found`/`mcp_market_not_found`；`409 mcp_session_not_live`/`mcp_name_conflict`/`mcp_config_conflict`/`mcp_plan_changed`/`mcp_write_busy`/`mcp_install_method_changed`；`422 mcp_not_installable`/`mcp_not_registry_managed`；`429 mcp_market_rate_limited`（有界整数秒 `Retry-After` 0..300，同时写入 body.retryAfter 与响应头）；`502 mcp_market_unavailable`/`mcp_market_bad_response`/`mcp_catalog_unavailable`；`503 mcp_config_unavailable`/`mcp_market_disabled`/`mcp_doctor_unavailable`；`504 mcp_market_timeout`/`mcp_catalog_timeout`/`mcp_doctor_timeout`/`mcp_write_outcome_unknown`。桥还会区分：

- 旧 Mini 无 MCP 路由：上游 `404` 且无已知错误码 → `502 mcp_mini_unsupported`，提示升级到支持 `mini-mcp-v1`。
- Mini 离线/不可达：连接拒绝或解析失败 → `502 mcp_mini_unavailable`；读超时按端点映射为目录/Market/Doctor 超时；写超时或发送后连接中断 → `504 mcp_write_outcome_unknown`，提示先重新读取配置再决定是否重试。
- Mini 鉴权失败：上游 `401` 映射为 `502 mcp_mini_auth_failed`，不会返回桥 `401` 导致前端清除 Web 会话。
- 会话不归属当前工作区、前缀或 metadata 不符：沿用 `409 PERI_SCOPE`；会话存在但无 live host 由 Mini 返回 `409 mcp_session_not_live`；显式提供的未知/不归属会话在写前失败，合法会话在保存期间失联只影响运行时收据。
- Market 路由响应缺 `x-peri-swarm-contract`、JSON content-type、无效 JSON 或 schema 不符 → `502 mcp_market_bad_response`；其余 MCP 路由 → `502 mcp_mini_bad_response`；未知上游错误 → `502 mcp_mini_error`，不转发上游 message。

工作台不直接读写 `~/.peri/settings.json`、不调用 peri CLI、不另启 Mini，也不会用空数组掩盖上游失败。真正的 Market 内容、候选转换与全局写盘由 Mini 在 `mini-mcp-v1` 及上述提议扩展实现后负责。

测试 mock 分为两层并保持官方形状与 Mini 错误映射分离：`tests/node/mcp-fixture.mjs` 同时提供回环 mock 的 Peri Market `/v0.1` 只读 Registry（`server` + `_meta["io.modelcontextprotocol.registry/official"]`（`status`/`isLatest`/时间戳）、对 `server.remotes[]` 的 `streamable-http` HTTP 候选、npm `packages[]` 及 `environmentVariables[].isSecret`、`metadata.count/nextCursor`，以及官方错误语义：短搜索/非法游标 422 `{error:string}`、未知名称或版本 404、写方法 405、目录不可用 503）和 mock Mini `/v1/peri/mcp`（把官方错误映射为 Mini 契约：422→400 `invalid_input`、404→404 `mcp_market_not_found`、503→502 `mcp_market_unavailable`、429→429 `mcp_market_rate_limited`，并投影为 `source`/`sourceAlias`=`peri-market` 等 DTO）。测试不联网，只验证 nsh 对拟议 Mini 契约的兼容与防御性校验，不代表真实 Mini 已实现 `/v1/peri/mcp`。

## 代码入口

- [server.mjs](server.mjs) 组装服务和命令行入口。[mini.mjs](mini.mjs) 管理 Mini 进程与连接，[dot.mjs](dot.mjs) 维护工作目录到助手会话的映射。
- [http/](http/) 负责请求校验、静态文件与前台回合的独占和释放。
- [managed/transport.mjs](managed/transport.mjs) 组合 Managed Agents 客户端、会话操作、历史分页、事件流和 MCP 管理调用。[projection.mjs](managed/projection.mjs) 把上游数据转换为工作台消息，[mcp.mjs](managed/mcp.mjs) 负责 MCP 白名单投影、错误映射与超时/重试分类。
- [errors.mjs](errors.mjs) 统一错误类型、脱敏和对外错误码。输入大小限制与界面共用 [input-size.mjs](../shared/input-size.mjs)。

## 验证

```sh
mise run test:node
mise run client:test
```

默认的 `mise run test` 只运行 Web 界面测试与 Node 测试；原生桌面客户端 UI 测试需显式运行 `mise run client:test`。`mise run verify` 保持 Web-first，依次执行 check、test 与 build。

生命周期测试使用隔离的临时目录、真实子进程和模拟网关，不启动个人数据库。托管模式出错时在仓库根目录检查 `mise -E mini run mini status` 和 `mise -E mini run mini logs`。
