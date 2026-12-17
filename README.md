# Peri 工作台

Linux 推荐先[安装 Mini 和 Sandbox 原生包](https://github.com/KonghaYao/peri/blob/main/deploy/peri-mini-native/README.md)，再使用[外接 Mini 模式](bridge/README.md#接入独立运行的-mini)连接已部署的服务。

Peri 的 NSH 应用共用一套 Web 与桌面界面，默认以 Web 为开发和运行环境。原生桌面客户端是显式 opt-in 的 client target（`client:dev` / `client:test`），默认 dev 和 test 不运行客户端。`npm run dev` 仅用于 Web UI 预览，完整工作台需通过 `mise run build` + `npm start` 由 bridge 同源提供页面和 API，启动输出会打印带一次性 token 的自动进入 URL。启动器管理本机 Swarm Mini，Node 服务通过 [OpenAI Managed Agents API](https://github.com/KonghaYao/peri/blob/main/docs/design/61-swarm-managed-api.md) 创建、恢复和控制会话。模型请求和工具执行归 Mini 管理，客户端无需安装独立的 Peri CLI。环境变量见[环境变量控制表](docs/environment-variables.md)。

## 第一次使用

1. 安装 mise 2026.12.1 或更新版本（本仓库固定 Node.js 24.22.3、NSH 0.9.0 与 Python 3.12.16），在仓库根目录执行 `mise install --locked`。mise 工具锁覆盖 Linux x86_64/aarch64 与 macOS arm64/x64；Windows 未配置工具锁，请按上游安装 NSH、Node.js 与 Python 并使用外接模式。
2. 需要托管 Mini（仅 Linux x86_64/aarch64，依赖 peri-mini Linux 发布物）时，在可信的单用户设备上按 [Mini 本机运行指南](https://github.com/KonghaYao/peri/blob/main/docs/reference/swarm-mini.md) 准备模型配置和平台依赖。在仓库根目录执行 `mise -E mini install --locked` 安装 `peri-swarm-mini`、`peri-sandbox` 和 `pgboxdb`，再执行 `mise -E mini run mini preflight`。无需提前启动 Mini。macOS、Windows 及其他平台请按[外接说明](bridge/README.md#接入独立运行的-mini)连接独立运行的 Mini，跳过托管预检。
3. 在仓库根目录选择一种启动方式。默认使用 Web；原生桌面客户端仅在显式选择 `client:dev` 时运行。将示例路径换成已有的本机目录。托管模式下给启动命令加上 `mise -E mini exec --`，例如 `mise -E mini exec -- npm start -- --cwd /path/to/project`，让工作台继承已安装的工具路径；外接模式使用 `mise exec --`。

### Web（默认）

日常开发可启动 Web 开发宿主（`nsh dev --target web --host 127.0.0.1`，即 `npm run dev`），它仅绑定 `127.0.0.1` 用于 UI 预览：不会启动 `bridge/server.mjs`，也不代理 `/api`，因此无法配对或连接 Mini。

```sh
mise run dev
```

要使用完整工作台（由 bridge 同源提供页面和 API，可配对并连接 Mini），先打包再启动服务：

```sh
mise run build
mise -E mini exec -- npm start -- --cwd /path/to/project
```

外接模式启动服务用 `mise exec -- npm start -- --cwd /path/to/project`。

在交互终端启动后，终端会打印带一次性 token 的自动进入地址 `http://127.0.0.1:<port>/?token=<token>`。前端读取 URL 中的 token 后会立即从地址栏清除该参数；服务端仅在带同源网页成功配对并返回 `X-Peri-Web-Session` 时消费 token，非法、失败或断连请求不会消耗 token，同一 token 二次使用返回 401。因此自动进入失败后可重新打开终端打印的 URL（若 token 仍有效），或手动输入配对码；成功配对后需重启 bridge 获取新 token。`npm run dev` 仅为 UI 预览，不启动 bridge、不代理 `/api`，因此不支持自动进入或连接 Mini。同一标签页刷新仍可通过 sessionStorage 恢复连接；若浏览器禁用临时存储、独立打开新标签页或服务重启，需重新配对。关闭标签页不会停止服务。在终端按 Ctrl+C 退出。启动器仅在 Mini 就绪、网关身份和受保护的会话接口通过校验后提供工作台。已有实例继续由原启动者管理。访问密钥只由服务端读取，网页不能指定可执行路径。详见[启动参数、复用策略和本机接口](bridge/README.md)。

### 桌面客户端（client target，显式 opt-in）

原生桌面客户端不会随默认 dev 或 test 运行，需要显式调用 `client:dev`。`desktop` 保留为兼容别名，指向同一命令。

```sh
mise -E mini exec -- npm run client:dev -- --cwd /path/to/project
```

外接模式改用 `mise exec -- npm run client:dev -- --cwd /path/to/project` 并设置 `PERI_NSH_MINI_URL` 与 `PERI_SWARM_API_KEY`（见[外接说明](bridge/README.md#接入独立运行的-mini)）。

从交互终端启动，保持终端打开。在窗口中输入本次配对码和服务端口。配对码只在本次启动有效。关闭启动器打开的窗口后，启动器等待自己创建的 Mini 退出。源码运行使用 NSH 本机开发宿主。macOS 14 以上的 Apple Silicon 机器可以用 `bash scripts/package-macos.sh` 构建签名应用，从生成的 `Peri.command` 启动。完整桌面发行目录使用随包提供的程序，临时签名包在目标 Mac 上按需执行 `bash scripts/sign-macos.sh`。Windows 需要[接入独立运行的 Mini](bridge/README.md#接入独立运行的-mini)。

**文件与信任范围**　`--cwd` 的规范路径标识工作区，未自动挂载项目目录。每个 `environment.type = "none"` 会话使用 Mini 管理的目录。目录分开不提供操作系统隔离，工具有可能以本机用户权限执行命令。只在可信设备使用，不向公网转发端口。项目说明随该项目每轮消息发送，文件、笔记和链接需手动选中。内容会交给配置的模型提供方。

## 聊天与 TUI 的对应关系

工作台的 `/` 菜单是客户端操作，不是 TUI 命令列表。选定会话前可用 `/model`；`/mcp` 在有无会话时都可用并打开 MCP 管理，选定会话后还可用 `/export`。Sidebar 的 plug 入口和「更多」菜单中的「MCP 管理」也始终可打开该面板。旧 `/tools` 命令已移除：仅当草稿整体精确为 `/tools` 时提示改用 `/mcp`，不会发送或进入待发队列；含 `/tools` 的普通文本照常发送。要查看本地工作区的 Coordinator 看板，请在对应的 Peri TUI 会话打开 `/kanban`。工作台没有 `/config` 或 `/kanban` 面板，聊天中的待办也不是工作区看板。

| 操作 | 工作台 |
| --- | --- |
| 起草与输入历史 | Enter 发送，Shift+Enter 换行。空输入框按上下方向键取回本会话最近一页和后续发送的输入。组合输入期间不触发提交。起草建议只填入输入框。 |
| 命令与资料 | 输入 `/` 选择帮助、搜索、资料、项目、MCP 管理、模型或导出等当前可用命令；`/mcp` 无会话也可用。输入 `@` 检索当前项目内保存的来源。支持添加 UTF-8 文件、链接和笔记。单次消息含说明及资料，按 Mini 保存的 JSON 编码计算，最多 1 MiB。 |
| 流式对话 | 阅读 Markdown、表格与代码，复制回复或代码，查看实际返回的思考摘要、上下文用量和待办。向上滚动时停止跟随，点击向下箭头回到最新消息。 |
| 工具与风险 | 工具卡按调用标识更新。展开核对参数、输出、错误和可用的编辑替换预览。回答单选、多选和文本问题。授权只对当前请求有效，关窗拒绝授权，问答可跳过或取消。 |
| 待发送与停止 | 生成中可显式加入一条待发消息、取回或取消。仅在原会话仍处于前台且本轮正常结束时自动继续。中断、切换会话或重开后需取回再发送。停止按钮请求取消，界面等待网关确认终态。 |
| 搜索与恢复 | Ctrl/⌘+K 检索项目、来源、标题和本次已打开的聊天正文，也可选择搜索其他聊天正文。Ctrl/⌘+F 由本机服务查找整个会话的消息和工具内容。上、下键按钮循环定位，向两侧滚动按需补页。Ctrl/⌘+Shift+O 新建会话。重新打开会话时读取历史并续接仍活动的回合。 |
| 模型与导出 | 创建会话前可指定服务端支持的模型 ID，留空使用默认模型。已有会话保留原模型。分享前可按页预览 Markdown。复制和导出会包含整份内容，注意其中可能包含资料正文。 |

会话和工具历史来自 Mini。项目归属、顺序、来源、偏好、草稿和待发消息由本机 bridge 服务端持久化，不再写入浏览器 `localStorage`：服务端按规范化工作目录的 SHA-256 隔离文件，放在 `$XDG_CONFIG_HOME/peri-nsh/workspaces/`（默认 `~/.config/peri-nsh/workspaces/`），目录 0700、文件 0600，使用原子替换和跨进程锁。每个 workspace 快照经共享校验后序列化总大小上限 8 MiB（资料仍单独限制 3 MiB），保存请求体上限为 8 MiB + 64 KiB。每次保存携带 `baseRevision`，另一窗口已更新时返回冲突，当前窗口保留未保存的草稿，请先备份再重开。

服务端无记录时只做一次性旧数据导入：优先读取旧桌面 `process.dataDir/workspaces/<sha256(key)>/current/` 指向的不可变 JSON 快照，其次才回退旧 NSH Storage / Web `localStorage`；过期 Storage 不覆盖桌面快照。合法旧数据经共享校验后保存到 bridge 再清理旧副本：旧桌面快照目录归档为 `<sha256(key)>.migrated`（冲突时追加时间戳，保留数据但不再重复导入），并移除旧 Storage/localStorage 键。服务端已有记录时以后端为准，不读取旧数据覆盖，加载完成后清理旧 localStorage 业务键。旧快照损坏、结构非法或迁移保存失败时保留原数据并进入可导出的未读取记录恢复路径；服务端记录损坏时保留原字节并提供导出备份入口。dot 助手有独立会话。移动会话只改变本机归属，不迁移 Mini 文件。归档、移出项目或移除本地记录不会删除服务端会话。对话恢复只接入当前工作区的 NSH 会话。

### 整理侧栏

- 拖动项目或会话调整顺序，把会话放到项目名上即可移入该项目。边缘可自动滚动，Esc 取消。也可用行尾菜单或 Alt+方向键调整。
- 拖动分隔条调宽，聚焦后可按左右键微调，双击或 Home 恢复默认。窄屏改用抽屉和整理菜单，手指滑动保留给滚动。
- NSH 0.9.0 的 `View.pan` 负责拖动手势，落点与插入提示共用同一套行坐标计算。视觉与交互遵循[前端规范](docs/standards/nsh.md)。

### MCP 管理

MCP 管理面板由 Sidebar 的 plug 入口、「更多」中的「MCP 管理」和 `/mcp` 打开，无会话时也可使用。面板包含「Installed（默认）」「Market」「Doctor」三个页签；默认只读取已保存到此 Mini 的全局配置和当前会话的只读视图，不预取 Market 或 Doctor，也不轮询。全局区域与当前会话区域各自加载、报错和重试，互不阻塞；当前会话错误（不在线、不归属当前工作区、会话不支持、旧 Mini 不支持、离线等）会显示明确提示，不会伪装成空列表。展示、展开或查看详情只展示白名单字段，不渲染 headers、env、凭据、未知原始字段或原始 JSON。

- **已保存到此 Mini（Installed）**：展示名称、传输、启用/禁用状态、Registry 来源别名（`sourceAlias`，缺失时回退 `source`）、版本、本机名与可卸载项。`writable=false`（例如注入配置）时显示只读提示并禁用安装/卸载。卸载前需确认，并明确这是全局配置变更：影响新装配和后续会话，已打开的会话不保证立即变化，不会自动重启或向其他会话扇出；手工配置或内置项不能在此卸载。
- **当前会话**：按当前选中的会话读取在线 MCP 摘要与详情（状态、传输、版本、计数、协议版本、端点、错误摘要），工具与资源可折叠并标记截断；返回列表保留状态与滚动位置。
- **Market**：只有进入 Market 页签才首次联网，展示来源别名（默认由 Mini 投影为 `peri-market`，官方部署为 Peri MCP Market，地址 `https://mcp-market.netlify.app`；nsh 不硬编码其他 Registry，也不允许输入 Registry URL）、标题/名称、描述、版本与状态（`deprecated` 显示警告）。支持搜索（非空搜索至少 3 个字符，短搜索错误可重试；分页游标失效与短搜索错误分别提示）、原样回传游标的分页加载和按精确 `name + version` 的详情请求；搜索、翻页、详情失败均可重试并保留已有列表，返回保留搜索词与列表。已安装徽标按全局规范化 `(source, registry.name)` 匹配 Market `(source, name)`，显示已安装版本与本机名，不根据会话连接态推断。
- **安装计划与写入**：Market 详情展示安全安装计划（`kind`、`transport`、`targetDisplay`、`registryType`、`registryBaseUrl`、`identifier`、`version`、`runtimeHint`、`warnings`）。可安装候选包括无需凭据的公网 HTTPS Streamable HTTP 与 npm/stdio 包；计划中的 URL userinfo/query/fragment 会脱敏，且拒绝明文 `http://`、带凭据/查询的 URL、不支持的 transport（不含 SSE）与计划/顶层字段不一致；nsh 只展示 Mini 投影的计划并提交受控写入，不执行命令或 npm，不直连 Registry，不直接读写本地 settings 文件，也不调用 CLI；不会写入 headers、env 或凭据。npm/stdio 包由 Mini 安装和运行，将以本机用户权限运行，需要用户确认来源可信。本机名称遵循 Peri 配置权威规则（非空、ASCII 字母数字/下划线/连字符、无长度上限、不能使用 `peri`/`workspace` 等保留名）。缺 `suggestedName`/`planTag` 或 `allowed=false` 时禁用安装并说明原因。安装/更新先进入确认步骤，明确全局影响、仅当前选中的在线会话可能热应用、其他会话不轮询也不自动新开。提交中防重复，写结果区分「提交中」「已保存」「部分失败」「提交未确认」：写后重读全局配置，并仅在提交时选中的会话仍为当前会话时重读该会话；结果未知（504/超时/网络）时停止自动重试并提示先核对配置。关闭弹窗不会中止已发送写入，也不代表撤回。
- **检查更新与更新**：Registry 受管的全局条目可检查更新，显示已是最新版本（含同版本安装声明变化提示）、可更新版本与安全更新计划，或不可用原因；`installMethodChanged:true` 时禁用/隐藏直接更新按钮并提示先卸载后重新安装。更新需确认并调用受控更新写入。`mcp_plan_changed` 提示重新检查，`mcp_install_method_changed` 提示需先卸载后重新安装；未知写入结果不盲目重试。
- **Doctor**：进入 Doctor 页签才首次运行静态诊断，可手动重新检查，不自动深度探测，不写配置。报告按服务器根节点展示诊断树，含中文状态（通过/警告/失败/未知/跳过）、阻塞标识、范围、传输、消息、修复建议、观测时间与可折叠子节点。深度诊断仅允许选定单个已保存的本机实例，明确提示可能主动连接或探测所选服务器，请求必须带 `localName`；结果区分静态与深度模式。错误可重试且不伪装空报告，长文本换行，交互项满足触控尺寸。

MCP 管理不包含 Registry 源编辑、OAuth 授权流程、会话级 stop/restart、重启或停止 Mini、Doctor 修复执行或任意扩展字段渲染。**契约状态**：真实 Mini 的 `/v1/peri/mcp` 路由尚未实现；Market、`check`、`update`、`doctor` 属于拟议契约扩展，当前界面仅以 Mock/fixture 验证，不应视为已在真实 Mini 上可用。

### 能力边界

当前以会话主流程为范围。模型接收文本，图片输入会明确报错。聊天工具卡展示已调用的工具与服务声明的 MCP；MCP 管理面板只提供上述受控的全局配置查看、安装/卸载/更新与诊断，不承担任意插件管理、凭据管理、Registry 源编辑或完整配置中心职责。没有将终端专用按键、子 Agent 管理、工作流控制、GenUI、Mermaid 图形渲染和主题切换移植成完整面板。思考力度、会话内切换模型等缺少当前 Mini 契约支持的设置不提供虚假入口。每个本机服务同时读取一个前台回合，生成中可浏览已存在的会话。

## 代码组织

NSH 从根目录的 [App.tsx](App.tsx) 挂载窗口。[Workbench](src/ui/shell/Workbench.tsx) 组合各区域、绑定快捷键，并在启动时观察应用生命周期与自动连接。

| 修改内容 | 代码位置 |
| --- | --- |
| 会话、消息、工作区的数据类型及默认值 | [src/domain.ts](src/domain.ts) |
| 会话导航、历史、回合、搜索与导出内容 | [src/chat/](src/chat/) |
| 项目管理、会话归属操作、来源导入 | [src/workspace/](src/workspace/) |
| 工作区切换与保存时序、会话列表、草稿、实时回复、窗口与连接状态 | [src/state/](src/state/) |
| 快照校验、旧 localStorage/桌面快照一次性导入、导出文件 | [src/storage/](src/storage/) |
| 本地服务请求、剪贴板与外部链接 | [src/client/](src/client/) |
| 视图与交互 | [src/ui/](src/ui/) 按 shell、chat、sidebar、workspace、connection 分组。通用控件在 [shared/](src/ui/shared/) |
| Mini 生命周期、HTTP 路由与 Managed Agents 协议 | [bridge/](bridge/README.md) |
| 界面与服务共用的输入大小校验 | [shared/input-size.mjs](shared/input-size.mjs) |
| 界面与服务共用的 workspace 校验与白名单清理 | [shared/workspace.mjs](shared/workspace.mjs) |

界面调用业务模块并读取状态。业务模块不导入视图。例如打开会话时，[navigation.ts](src/chat/navigation.ts) 选择会话，[turn.ts](src/chat/turn.ts) 将恢复回合的回调传给 [history.ts](src/chat/history.ts)。历史模块负责合并请求、校验归属并更新尾页。[historyWindow.ts](src/ui/chat/historyWindow.ts) 只管理当前阅读窗口。

客户端通过回环 HTTP 调用 Node 服务。`src/` 与 `bridge/` 互不导入。跨运行时共用的纯函数放在根目录 `shared/`，避免引入 NSH 或 Node 专用依赖。

## 开发与验收

```sh
mise install --locked
mise run dev
mise run check
mise run test
mise run client:test
mise run test:e2e
mise run build
mise run verify
python3 -m pip install playwright
python3 -m playwright install chromium
mise -E mini exec -- npm run dogfood
```

`mise run dev` 仅启动绑定 `127.0.0.1` 的 Web 开发宿主（`npm run dev`）用于 UI 预览，不启动 bridge 也不代理 `/api`；完整工作台需先 `mise run build`，再用 `mise -E mini exec -- npm start -- --cwd /path/to/project`（外接模式 `mise exec -- npm start -- --cwd /path/to/project`）由 bridge 同源提供页面和 API。`mise run test` 依次运行 [NSH Web 界面测试](tests/ui/) 和 [Node 测试](tests/node/)，可用 `mise run test:ui` 或 `mise run test:node` 单独运行。默认 Web 测试不包含原生桌面客户端用例；这些用例位于 [tests/client/](tests/client/)，需显式运行 `mise run client:test`（`npm run client:test`）。`mise run verify` 依次执行 check、Web test 与 build。浏览器场景和模拟网关放在 [tests/e2e/](tests/e2e/)，`mise run test:e2e` 用 Python 标准库单独测试网关重试；需要 Playwright 的浏览器验收与性能测试单列，见下文与 [CI 说明](.github/workflows/ci.yml)。

Dogfood 用隔离的 HOME、临时模型配置和数据目录，需通过 `mise -E mini install --locked` 准备 Linux peri-mini runtime（`peri-swarm-mini`、`peri-swarm`、`peri-sandbox`、`pgboxdb`），保留 Mini 默认端口空闲。离线启动不读取个人模型密钥。测试走实际 Web 构建、Node 服务、Mini、PGBoxDB 和工具链，上游模型由确定性的回环服务扮演。默认将截图写入 `.nsh/dogfood/`。也可指定 `npm run dogfood -- --chromium /path/to/chromium --screens /path/to/output`。详见[验证步骤及环境差异](docs/verification/nsh-mini.md)。

### 长会话性能测试

装好上述 Playwright、Chromium 后，在本目录执行以下命令。可追加 `--chromium /path/to/chromium` 选择现有的 Chromium。

```sh
mise run build
mise run perf:history -- --messages 12000 --runs 3
mise run perf:heap -- --jumps 256
```

每轮使用独立的浏览器、临时工作区和真实 Node 服务。测试网关模拟 Managed Agents 的分页和事件流，默认单会话包含 6,000 对问答，另有 600 对工具调用与结果。脚本核对网关投递顺序、页面内实际可见的记录、搜索和一次后续发送。默认在 `.nsh/long-history/` 输出截图和 `metrics.json`，每次重跑请指定不同的 `--out` 目录以保留旧结果。

打开会话只取最新一页。每页按约 64 个上游条目分组，工具输入输出也占条目，单个超长回合保持完整。前端保留最多三页阅读窗口，另留尾页接收新回合。切换会话会取消旧请求。搜索只返回命中数、当前命中所在的一页和页内位置。首次查找需要本机 Node 服务扫描会话，缓存超出预算或失效后会重新扫描。完整导出仅在主动分享时读取，预览按页展示。

固定数据和 1440×960 视口下，脚本检查首屏上游读取量、往返翻页边界、查找目标、可见记录连续性、挂载行数和后续发送。帧间隔与耗时供同机对照。内存测试先预热，再交替换词、循环跳转、关窗重开，比较强制回收后的 JS 堆、后备存储、DOM 和监听器数量。默认输出 `.nsh/heap-history/heap.json`。真实 Mini 与模拟网关的测量条件见[验证记录](docs/verification/nsh-mini.md)。
