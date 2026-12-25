# Peri 工作台

Linux 推荐先[安装 Mini 和 Sandbox 原生包](https://github.com/KonghaYao/peri/blob/main/deploy/peri-mini-native/README.md)，再使用[外接 Mini 模式](bridge/README.md#接入独立运行的-mini)连接已部署的服务。

Peri 的 NSH 应用共用一套 Web 与桌面界面，默认以 Web 为开发和运行环境。原生桌面客户端是显式 opt-in 的 client target（`client:dev` / `client:test`），默认 dev 和 test 不运行客户端。`npm run dev` 仅用于 Web UI 预览，完整工作台需通过 `mise run build` + `npm start` 由 bridge 同源提供页面和 API，启动输出会打印带一次性 token 的自动进入 URL。启动器管理本机 Swarm Mini，Node 服务通过 [OpenAI Managed Agents API](https://github.com/KonghaYao/peri/blob/main/docs/design/61-swarm-managed-api.md) 创建、恢复和控制会话。模型请求和工具执行归 Mini 管理，客户端无需安装独立的 Peri CLI。环境变量见[环境变量控制表](docs/environment-variables.md)。

## 第一次使用

1. 安装 mise 2026.12.1 或更新版本（本仓库固定 Node.js 24.22.3、NSH 0.11.0 与 Python 3.12.16），在仓库根目录执行 `mise install --locked`。mise 工具锁覆盖 Linux x86_64/aarch64 与 macOS arm64/x64；Windows 未配置工具锁，请按上游安装 NSH、Node.js 与 Python 并使用外接模式。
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

首次执行 `mise run build` 会按 [web/package-lock.json](web/package-lock.json) 安装本地渲染依赖。未使用 mise 时，先执行 `npm ci --prefix web --ignore-scripts`，再运行 `npm run build`。发布 Web 包时保留整个 `.nsh/out/Peri/` 目录，包括 `chat/`。直接执行 `nsh package --target web` 只完成第一步。

外接模式启动服务用 `mise exec -- npm start -- --cwd /path/to/project`。

在交互终端启动后，终端会打印带一次性 token 的自动进入地址 `http://127.0.0.1:<port>/?token=<token>`。前端读取 URL 中的 token 后会立即从地址栏清除该参数；服务端仅在带同源网页成功配对并返回 `X-Peri-Web-Session` 时消费 token，非法、失败或断连请求不会消耗 token，同一 token 二次使用返回 401。因此自动进入失败后可重新打开终端打印的 URL（若 token 仍有效），或手动输入配对码；成功配对后需重启 bridge 获取新 token。`npm run dev` 仅为 UI 预览，不启动 bridge、不代理 `/api`，因此不支持自动进入或连接 Mini。同一标签页刷新仍可通过 sessionStorage 恢复连接；若浏览器禁用临时存储、独立打开新标签页或服务重启，需重新配对。关闭标签页不会停止服务。在终端按 Ctrl+C 退出。启动器仅在 Mini 就绪、网关身份和受保护的会话接口通过校验后提供工作台。已有实例继续由原启动者管理。访问密钥只由服务端读取，网页不能指定可执行路径。详见[启动参数、复用策略和本机接口](bridge/README.md)。

### 桌面客户端（client target，显式 opt-in）

原生桌面客户端不会随默认 dev 或 test 运行，需要显式调用 `client:dev`。服务配置了桌面程序时，网页的「更多」菜单会提供「打开桌面应用」。桌面端可从「更多」直接打开网页版。`desktop` 保留为兼容别名，指向同一命令。

从源码直接启动或执行 macOS 打包脚本前，先构建一次聊天预览资源。已执行完整 Web 构建可跳过第一行。修改 `web/` 后请重新构建。没有 mise 时，安装上述依赖后可用 `npm run build:chat`。

```sh
mise run chat:assets
mise -E mini exec -- npm run client:dev -- --cwd /path/to/project
```

外接模式改用 `mise exec -- npm run client:dev -- --cwd /path/to/project` 并设置 `PERI_NSH_MINI_URL` 与 `PERI_SWARM_API_KEY`（见[外接说明](bridge/README.md#接入独立运行的-mini)）。

从交互终端启动，保持终端打开。在窗口中输入本次配对码和服务端口。配对码只在本次启动有效。关闭启动器打开的窗口后，启动器等待自己创建的 Mini 退出。源码运行使用 NSH 本机开发宿主。macOS 14 以上的 Apple Silicon 机器可以用 `bash scripts/package-macos.sh` 构建签名应用，从生成的 `Peri.command` 启动。完整桌面发行目录使用随包提供的程序，临时签名包在目标 Mac 上按需执行 `bash scripts/sign-macos.sh`。Windows 需要[接入独立运行的 Mini](bridge/README.md#接入独立运行的-mini)。

**文件与信任范围**　`--cwd` 的规范路径标识工作区，未自动挂载项目目录。每个 `environment.type = "none"` 会话使用 Mini 管理的目录。目录分开不提供操作系统隔离，工具有可能以本机用户权限执行命令。只在可信设备使用，不向公网转发端口。项目说明随该项目每轮消息发送，文件、笔记和链接需手动选中。内容会交给配置的模型提供方。

## 项目、成员与 Quest

点「新建项目」定义团队。选择[软件研发](template/01-software.md)、[调研分析](template/02-research.md)或[内容创作](template/03-editorial.md)，核对项目说明，点成员行修改名称、职责或首席身份，也可增删 Agent。「自定义」允许从零组建或先建空项目。切换模板会暂存各组修改，项目名称、手写说明和 Git 地址保持不变。

点「创建项目」后才会按顺序创建独立的 Mini 会话，自动打开第一位项目首席，未设首席时打开第一位成员。创建过程不会发送消息。部分失败时，在当前表单点「继续创建」只补齐缺失成员。已保存的成员会保留，刷新页面会丢失未完成的表单和未确认的重试标识。若绑定 Git，首次发送或接收分派时准备该成员的工作树。

[模板格式与示例](template/README.md)介绍如何添加新模板。重新打开新建页面就能读取本机客户端 `template/` 目录的 Markdown。文档只提供初始值，已有项目不随模板变化。

侧栏每个项目是一个分组。空的系统默认分组会隐藏，旧会话、草稿、项目来源和手动配置会保留。点项目行的「＋」创建成员，填写名称和职责。每个成员对应一个独立的 Mini 会话，有自己的历史、草稿、待发消息和工作目录。已有会话保留原题，可从「聊天选项 → 成员设置」命名或设为项目首席。拖动成员可调整顺序。

| 对象 | 归属和操作 |
| --- | --- |
| 首席执行官 | 固定在侧栏上方，第一次打开时创建独立会话，可向各项目的未归档会话分派任务。 |
| 项目首席 | 在成员设置中启用。可向同一项目内的其他未归档会话分派，包括把收到的工作继续拆给同事。 |
| Quest | 一次请求及其回复、执行过程和工具结果。点标题折叠，点引用图标追加到草稿，查找命中会展开。 |
| Task | 首席从某条 Quest 发给另一个会话的一次任务。任务链记录发起方、接收方、原 Quest 和接收方的实际回合。普通提问、分工建议、待办和工具调用均不计入。 |

### 授权 CEO 自主分派一次

在「首席执行官」的输入框中写明目标、交付物、决策权限和验收条件。点「自主分派」并选择项目，只有一个可用项目时会自动选中。核对授权提示后点「发送」。默认仍为手动分派，下一条消息、排队消息和重开的草稿不会沿用这次授权。

- CEO 在所选项目内安排任务，负责人可继续拆分。每轮最多分派 6 人，从 CEO 开始最多 3 层、共 18 项自动任务。计划必须完整匹配授权名单，无法识别时不会部分发送。
- 每项工作均启用向直接上级追问和逐级验收。实际是否需要追问或退回由模型判断。普通问题、权限审批和无法自动决定的事项仍交给用户。任务链可以查看证据、返工和受阻项。
- 全部通过后，CEO 在原会话汇总公开交付正文和验收证据。工作台不会同步成员工作目录。需要可复用代码、数据或文字时，要求成员在回复里交付，避免只报告本地路径。
- 自主协作涉及多次模型调用，使用各会话已有的模型、历史和工具权限。项目名单限制消息路由，无法隔离模型已经知道的信息。请选择可信项目，不要在任务中填写密钥。

### 分派和回看

1. 在首席会话里写明需求。首席会收到可分派的项目和具名成员名单。模型按提示给出可识别的分工建议时，点回复下的「分派给…」预填任务。也可用任意 Quest 右侧的分派按钮手动选择，输入框上方的「分派任务」对应最新一条需求。
2. 核对接收项目、成员与任务内容，点「确认分派」。工作台只传递确认过的任务文字和发起者名称。成员使用自己的职责、项目说明与会话历史，双方草稿保持原样。分派不自动转发附件、原会话正文或首席所在项目的说明。
3. 同一 Quest 可以派给多位成员。不同成员并行，同一成员按确认顺序执行。成员第二行显示当前执行的任务，后续委派只增加排队数。打开任务详情可以撤销排队任务。执行后请进入该成员的会话停止生成、确认工具操作或回答问题。
4. 默认只在任务链显示新结果。点开详情可核对原回合，选择「引用结果到输入框」可追加到首席的草稿。需要自动汇总时，在确认分派前开启「完成后唤醒首席」。成员完成且有最终答复时，服务会在首席可用后额外发起一次模型调用。回报保留原 Quest 与 Task 的关联，不计为新派单。
5. 关闭网页后，运行中的 bridge 仍会投递队列和接收结果。退出整个应用会停止这一服务。重启同一工作台时，服务会按原始标识核对 Mini 回执和未完成的委派。

默认模式下，「已完成」表示成员的这一回合正常结束，仍需核对交付物和后续分工。结果通知、汇总、用户提问和工具审批分别处理。已受理但查不到原回合时显示「待核实」，后台继续核对，不会另开回合重做。

工作区快照保留成员设置和旧任务关联。新任务单独保存在本机的[调度记录](bridge/README.md#团队任务)。待投递时记录包含必要的任务或回报正文，Mini 接收后移除对应正文。自动协作还会保留问题、任务摘要、验收证据、结论和异常原因。手动引用的内容随草稿保存。工作区快照不含调度记录，不能用它迁移正在执行的任务。首席身份约束工作台派单，不提供操作系统权限隔离。

### 追问与逐级验收

成员在已确认的任务中可以向直接派单人追问。工作台识别专用的 `ask_back` 表单，等上级会话可用时请求一次答复，把答案送回成员原回合。上级无法判断时，请在该成员会话里回答。普通提问和工具审批仍由你处理。追问可能额外调用模型。

派单时可开启「逐级自动验收」，默认关闭，与「完成后唤醒首席」二选一。下级任务沿用已开启的验收。以 CEO 派给项目负责人、负责人再派给开发和测试为例。

1. 负责人给出两条建议。逐条确认后两人可以并行工作。暂不采用的建议可在任务详情里明确放弃，已经派出的任务仍须通过。
2. 负责人分别核对两份结果。通过需要证据和结论。退回需要具体原因，返工沿用同一条任务，点详情可查看最新交付。失败或已取消的子任务会阻塞上级，可重新分派给原成员，明确选择要替换的旧项。
3. 两人均通过后，CEO 收到负责人交付和两条验收记录，进行最后一次验收。验收和返工会额外调用模型。模型给出的证据仍需自行核对。
4. 缺少证据、答复无法识别、连续四次退回或连续两次交付无变化时暂停。核对后可以「重新验收」当前交付，也可「取消验收」。取消上级验收不会停止已派出的子任务。

## 从项目开始工作

在侧栏选择项目后，可以直接写新消息，也可以从「最近聊天」继续上次的任务。首页展示项目名称和说明摘要，打开右上角的项目设置可编辑完整说明和 Git 绑定。点击「规划任务」「审阅代码」或「整理资料」只会补充草稿。

- **保存和引用资料**　在「项目来源」里添加文件、链接或笔记，只保存到项目。点击条目可预览，点右侧「引用」加入当前草稿。输入框里的资料标签可打开详情，旁边的 × 只移除本次引用。
- **起草**　点击输入框工具栏的「引用」或输入 `@` 筛选本项目资料，点「多选资料」可批量选择。点击「指令」或在行首输入 `/` 查找命令。用方向键选择、Enter 确认、Esc 关闭。窄屏保留图标。
- **切换任务**　各项目和聊天分别保留草稿与引用。侧栏标出草稿、待发和当前运行状态。模型偏好本身不会显示为草稿。
- **查找与跳转**　按 Ctrl/⌘ + K 或点击侧栏搜索，查找聊天、项目、资料及常用操作。方向键选中后按 Enter 打开，Esc 退出。跨项目资料先预览，未打开聊天的正文需显式选择搜索。

## 设置与会话管理

点击侧栏底部的头像进入「设置」，齿轮直接打开「连接管理」。窄屏先点左上角展开侧栏。设置、会话管理、新建项目、项目设置和 MCP 插件与聊天共用右侧工作区。点左上角的返回箭头或按 Esc 可回到原聊天或项目，聊天草稿和阅读位置保留。

- 在「个人设置」预览头像、修改本地显示名，点击「保存」后侧栏同步更新。可选知更鸟（默认）、黑猫、橄榄树、帆船或名字首字。切换设置标签会保留草稿，离开设置页会放弃未保存的修改。头像随应用提供，工作区和备份只记录所选头像的标识。
- 在「连接管理」查看当前工作区或重新配对。切换标签时会清除尚未提交的配对码。「本地数据」可查看和备份工作区。「快捷键与帮助」也可通过 `/help` 进入。
- 在「个人设置」或「更多」中打开「Peri 会话」与归档列表，可刷新、翻页、继续聊天，或恢复并打开已归档的会话。
- 新建或编辑项目时，GitHub 仓库选择器会覆盖在表单上。关闭选择器可继续填写。全局搜索、删除确认和工具授权也各自使用弹窗，Esc 优先处理最上层。
- 工作台跟随系统的「减少动态效果」设置。切页和抽屉开合不会提交草稿或停止后台会话。

## 聊天正文与工具调用

任务计划和工具卡直接显示在对应的助手回复中。点击工具卡可展开参数、输出或错误，再次点击即可收起。桌面和窄屏使用相同的操作。重新打开历史会话时，在原消息中查看工具结果。

- 助手回复支持流式 Markdown、表格、引用和代码复制。用户输入按原文显示。复制整条回复或导出时保留原始内容。
- `mermaid` 和 `mmd` 代码块可预览，点图放大或缩小。包含外部资源、交互指令或不支持的样式时显示源码。
- 一条回复可包含一个顶层 `openui` 或 `openui-lang` 围栏，周围可以混排 Markdown 和图表。多个围栏、嵌套示例或结束时仍未闭合的程序保留为代码。完整的裸 `root = Stack(...)` 也可识别。
- OpenUI 的 `@ToAssistant` 只将简短的追问文字填入草稿。已有草稿时可选择保留，发送前仍可编辑。不会附带隐藏上下文或表单值，也不会直接打开链接、调用工具或批准操作。工具审批始终使用工作台的确认窗口。
- Web 仅在出现相关内容时加载本地渲染器。桌面端默认显示源码，点「预览」后使用回环服务的本地页面。两端均可切换和复制源码，加载失败时可重试。若指定了 `--dist`，请确认该目录包含 `chat/desktop.html`。

[查看混排示例与复现测试](tests/e2e/rich_chat.py)

## 聊天与 TUI 的对应关系

工作台的 `/` 菜单是客户端操作，不是 TUI 命令列表。选定会话前可用 `/model`；`/mcp` 在有无会话时都可用并打开 MCP 插件，选定会话后还可用 `/export`。侧栏的「MCP 插件」位于底部个人设置上方，窄屏可直接点按顶栏的插头图标。旧 `/tools` 命令已移除：仅当草稿整体精确为 `/tools` 时提示改用 `/mcp`，不会发送或进入待发队列；含 `/tools` 的普通文本照常发送。要查看本地工作区的 Coordinator 看板，请在对应的 Peri TUI 会话打开 `/kanban`。工作台没有 `/config` 或 `/kanban` 面板，聊天中的待办也不是工作区看板。

| 操作 | 工作台 |
| --- | --- |
| 起草与输入历史 | Enter 发送，Shift+Enter 换行。空输入框按上下方向键取回本会话最近一页和后续发送的输入。组合输入期间不触发提交。起草建议只填入输入框。 |
| 命令与资料 | 输入 `/` 选择帮助、搜索、资料、项目、MCP 插件、模型或导出等当前可用命令；`/mcp` 无会话也可用。输入 `@` 检索当前项目内保存的来源。支持添加 UTF-8 文件、链接和笔记。单次消息含说明及资料，按 Mini 保存的 JSON 编码计算，最多 1 MiB。 |
| 流式对话 | 阅读 Markdown、表格与代码，复制回复或代码，查看实际返回的思考摘要、上下文用量和待办。向上滚动时停止跟随，点击向下箭头回到最新消息。 |
| 工具与风险 | 工具卡按调用标识更新。展开核对参数、输出、错误和可用的编辑替换预览。回答单选、多选和文本问题。授权只对当前请求有效，关窗拒绝授权，问答可跳过或取消。 |
| 待发送与停止 | 生成中可显式加入一条待发消息、取回或取消。仅在原会话仍处于前台且本轮正常结束时自动继续。中断、切换会话或重开后需取回再发送。停止按钮请求取消，界面等待网关确认终态。 |
| 搜索与恢复 | Ctrl/⌘+K 检索项目、来源、标题和本次已打开的聊天正文，也可选择搜索其他聊天正文。Ctrl/⌘+F 由本机服务查找整个会话的消息和工具内容。上、下键按钮循环定位，向两侧滚动按需补页。Ctrl/⌘+Shift+O 新建会话。重新打开会话时读取历史并续接仍活动的回合。 |
| 模型与导出 | 创建会话前可指定模型服务支持的完整 ID。Mini 0.1.0 会原样传递该值，留空使用默认模型。已有会话只显示服务返回的模型名称。新消息在历史、搜索和 Markdown 中保留原话和附件名。旧记录、模型回复及工具输出中仍可能出现资料正文，分享前请预览。 |

会话和工具历史来自 Mini。成员设置、任务关联、项目归属、顺序、来源、偏好、草稿和待发消息由本机 bridge 服务端持久化，不再写入浏览器 `localStorage`：服务端按规范化工作目录的 SHA-256 隔离文件，放在 `$XDG_CONFIG_HOME/peri-nsh/workspaces/`（默认 `~/.config/peri-nsh/workspaces/`），目录 0700、文件 0600，使用原子替换和跨进程锁。每个 workspace 快照经共享校验后序列化总大小上限 8 MiB（资料仍单独限制 3 MiB），保存请求体上限为 8 MiB + 64 KiB。每次保存携带 `baseRevision`，另一窗口已更新时返回冲突，当前窗口保留未保存的草稿，请先备份再重开。

服务端无记录时只做一次性旧数据导入：优先读取旧桌面 `process.dataDir/workspaces/<sha256(key)>/current/` 指向的不可变 JSON 快照，其次才回退旧 NSH Storage / Web `localStorage`；过期 Storage 不覆盖桌面快照。合法旧数据经共享校验后保存到 bridge 再清理旧副本：旧桌面快照目录归档为 `<sha256(key)>.migrated`（冲突时追加时间戳，保留数据但不再重复导入），并移除旧 Storage/localStorage 键。服务端已有记录时以后端为准，不读取旧数据覆盖，加载完成后清理旧 localStorage 业务键。旧快照损坏、结构非法或迁移保存失败时保留原数据并进入可导出的未读取记录恢复路径；服务端记录损坏时保留原字节并提供导出备份入口。移动会话只改变本机归属，不迁移 Mini 文件。归档、移出项目或移除本地记录不会删除服务端会话。对话恢复只接入当前工作区的 NSH 会话。

### 整理侧栏

- 有可用的移动目标时，行尾会显示整理菜单。拖动项目或会话可调整顺序，把会话放到项目名上即可移入该项目。边缘可自动滚动，Esc 取消。也可用行尾菜单或 Alt+方向键调整。
- 拖动分隔条调宽，聚焦后可按左右键微调，双击或 Home 恢复默认。窄屏改用抽屉和整理菜单，手指滑动保留给滚动。
- NSH 0.11.0 的 `View.pan` 负责拖动手势，落点与插入提示共用同一套行坐标计算。视觉与交互遵循[前端规范](docs/standards/nsh.md)。

### 项目 Git 绑定与克隆

新建项目和项目设置共用同一张「Git 绑定」表单，可填写可选的仓库地址（`https://host/owner/repo[.git]`、`ssh://git@host/...` 或 `git@host:owner/repo[.git]`）。前后端使用同一套校验：拒绝 `file://`、`ext::`、带用户名/密码的地址、查询参数/片段、空白/控制字符、以 `-` 开头和超长地址，也不保存或回显凭据。无绑定的项目保持原行为。

- **从 GitHub 选择**：本机有可执行的 `gh` 且已登录时，可在选择器中浏览 `gh repo list --limit 50 --json nameWithOwner,description,isPrivate,url` 返回的仓库并选入表单；手动填写始终可用。`gh` 未安装、未登录、超时、输出异常或列表为空时，选择器给出说明和重试，返回表单即可继续手动填写；打开选择器前不会探测 `gh`。
- **自动克隆**：新建项目或修改绑定保存成功后，前端调用 `POST /api/git/clone` 异步启动中心克隆；保存失败（例如工作区冲突）或地址未变化时不启动。同一项目并发请求只保留一个克隆任务，同 URL 幂等返回当前状态；活动克隆期间修改为新 URL 时工作区保存仍成功，但克隆启动返回 `clone_in_progress`，界面显示待重试中文错误，旧任务结束后重试即可开始新 URL（旧目录保留）。超时或 bridge 关闭会终止整棵子进程树并清理本次临时目录。
- **目录与状态**：克隆根目录默认是 `$XDG_DATA_HOME/peri-nsh/repos`（未设置 `XDG_DATA_HOME` 时为 `~/.local/share/peri-nsh/repos`），可用 `--repos-dir` 覆盖；实际目录为 `<reposDir>/<sha256(realpath --cwd)>/<projectId>/<repoName>`，不写入 `--cwd`。仓库根目录、工作区目录或状态文件为符号链接/越界时拒绝克隆（`git_target_unsafe`）。状态单独保存在 `<reposDir>/<workspaceHash>/git-state.json`（0600 原子写，跨进程锁合并），不进入 workspace 快照，也不改变保存 revision；建议同一 workspace 只运行一个 bridge 实例，避免多实例并发操作同一项目。项目页仅在排队、克隆中或失败/待重试时显示状态提示，克隆完成后不再显示，项目设置仍显示排队、克隆中、已克隆（含本地路径）和失败/待重试（原因与重试）；页面只在当前带 Git 绑定的项目上查询状态，并仅在进行中时轮询。bridge 重启会把进行中的状态改为 `clone_interrupted` 失败，并在本地目录丢失时把 `ready` 降级为 `clone_missing` 失败。
- **会话工作树**：托管 Mini 中，对绑定仓库已克隆的项目，发送前从中心克隆为每个项目会话创建独立的 Git worktree，工作目录路径不变，仓库文件可直接从当前目录访问。新会话在 Mini 初始化前就位，可加载仓库上下文；已有会话只填充空目录或复用同一工作树，不刷新初始化时已冻结的上下文。非空冲突或不安全路径会保留原文件和草稿，不发送消息。
- **适用范围**：外接 Mini（即使同机）、无绑定、中心克隆未就绪、尚无 HEAD 提交或与当前绑定不匹配时不创建工作树，不影响聊天。仓库路径不会随消息发送。清除绑定或移除项目不会删除中心克隆、已有工作树或克隆状态；会话已使用其他仓库时，不自动切换，请新建项目会话。

### MCP 插件

从侧栏「MCP 插件」、窄屏顶栏的插头图标、全局搜索或 `/mcp` 进入。插件页与聊天共用右侧工作区。默认显示「已安装」，仅从本机读取 Peri 全局配置。打开「插件市场」或主动检查更新时才会请求市场。

宽屏可直接用左侧栏切换项目或聊天。详情和配置页的左上角箭头返回列表，列表页的箭头返回原工作区。按 Esc 可离开插件页，原会话的草稿和阅读位置会保留。若已打开全局搜索或侧栏抽屉，Esc 会先收起它。

1. 搜索插件。默认先查 peri-market，也可切到 MCP Registry。切换后才向该市场发起请求，不会在失败时自动把关键词转发给其他市场。若已配置自己的市场列表，则沿用该列表。非空搜索词至少 3 个字符。
2. 确认安装。核对来源、版本、启动命令或服务地址，填写本机名称。安装只把审阅过的配置写入 Peri 的 `mcpServers`。本地 npm 插件启动时会以当前用户身份运行第三方代码，可能无需逐次确认。远程插件会接收调用参数。请仅安装可信服务。
3. 配置插件。在「已安装」中可停用、启用或选择加载方式。「按需查找」让模型先搜索需要的工具。「直接提供给模型」会把插件的全部工具加入模型上下文。首次连接需要等待，列表中已启用不代表已连通。
4. 查看实际调用。使用托管 Mini 时，保存后新建聊天并提出需要该插件的任务。在助手回复中找到对应的插件名与工具名，点开工具卡核对或复制结果和参数。外接 Mini 需在服务端另行配置。
5. 检查更新或卸载。更新前可查看安装变化。更换安装方式需先卸载。卸载仅移除对应的受管配置，手工或内置条目不会被删除。**停用或卸载不终止已打开的对话，这些对话仍可能调用原工具。**

环境注入或不可写时页面只读。配置只允许调整启用状态与加载方式，不读取或编辑密钥、环境变量及请求头。市场源编辑、OAuth 授权、在线状态和会话热更新暂未提供。写入遇到冲突时先重新读取，核对当前状态后再提交。并发写入限制见[本机服务说明](bridge/README.md)。下文列出[第三方插件验收步骤](#第三方插件验收)。

### 能力边界

当前以会话主流程为范围。模型接收文本，图片输入会明确报错。聊天工具卡展示已调用的工具与服务声明的 MCP；MCP 插件页只提供上述受控的全局配置查看、启停、加载方式、安装/卸载/更新，不承担任意插件管理、凭据管理、Registry 源编辑或完整配置中心职责。没有将终端专用按键、子 Agent 管理、工作流控制和主题切换移植成完整面板。思考力度、会话内切换模型等缺少当前 Mini 契约支持的设置不提供虚假入口。每个会话有独立的回复流、待答问题和取消操作。切换会话不会终止后台成员的工作。

## 代码组织

NSH 从根目录的 [App.tsx](App.tsx) 挂载窗口。[Workbench](src/screens/shell/Workbench.tsx) 组合各区域、绑定快捷键，并在启动时观察应用生命周期与自动连接。

| 修改内容 | 代码位置 |
| --- | --- |
| 会话、消息、工作区的数据类型及默认值 | [src/domain.ts](src/domain.ts) |
| 会话导航、历史、回合、搜索与导出内容 | [src/chat/](src/chat/) |
| 项目管理、会话归属操作、来源导入 | [src/workspace/](src/workspace/) |
| 工作区切换与保存时序、会话列表、草稿、实时回复、窗口与连接状态 | [src/state/](src/state/) |
| 快照校验、旧 localStorage/桌面快照一次性导入、导出文件 | [src/storage/](src/storage/) |
| 本地服务请求、剪贴板与外部链接 | [src/client/](src/client/) |
| 视图与交互 | [src/screens/](src/screens/) 按 shell、chat、sidebar、workspace、connection 分组；通用控件与样式基础在 [src/ui/](src/ui/) |
| Markdown 与图表、OpenUI | [NSH TextView](src/ui/rich-text.tsx) 与[预览控件](src/ui/chat-block.tsx)负责原生交互。[web/](web/) 按需加载 Mermaid 和 Peri SDK 的 OpenUIProgram。构建时校验[围栏切分器](src/chat/openui-fence.ts)与 SDK 一致。 |
| Mini 生命周期、HTTP 路由与 Managed Agents 协议 | [bridge/](bridge/README.md) |
| 界面与服务共用的输入大小校验 | [shared/input-size.mjs](shared/input-size.mjs) |
| 界面与服务共用的 Git 仓库地址校验 | [shared/git-url.mjs](shared/git-url.mjs) |
| 界面与服务共用的 workspace 校验与白名单清理 | [shared/workspace.mjs](shared/workspace.mjs) |

界面调用业务模块并读取状态。业务模块不导入视图。例如打开会话时，[navigation.ts](src/chat/navigation.ts) 选择会话，[turn.ts](src/chat/turn.ts) 将恢复回合的回调传给 [history.ts](src/chat/history.ts)。历史模块负责合并请求、校验归属并更新尾页。[historyWindow.ts](src/screens/chat/historyWindow.ts) 只管理当前阅读窗口。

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
mise exec -- npm run test:chat
mise exec -- npm run test:workspace
mise -E mini exec -- npm run dogfood
mise -E mini exec -- npm run test:mini-workspace
mise -E mini exec -- npm run test:mini-team
mise -E mini exec -- npm run test:mini-parallel
mise -E mini exec -- npm run test:mini-dispatch
mise -E mini exec -- npm run test:mini-coordination
mise -E mini exec -- npm run test:mini-git
```

`mise run dev` 仅启动绑定 `127.0.0.1` 的 Web 开发宿主（`npm run dev`）用于 UI 预览，不启动 bridge 也不代理 `/api`；完整工作台需先 `mise run build`，再用 `mise -E mini exec -- npm start -- --cwd /path/to/project`（外接模式 `mise exec -- npm start -- --cwd /path/to/project`）由 bridge 同源提供页面和 API。`mise run test` 依次运行 [NSH Web 界面测试](tests/ui/) 和 [Node 测试](tests/node/)，可用 `mise run test:ui` 或 `mise run test:node` 单独运行。默认 Web 测试不包含原生桌面客户端用例；这些用例位于 [tests/client/](tests/client/)，需显式运行 `mise run client:test`（`npm run client:test`）。`mise run verify` 依次执行 check、Web test 与 build。浏览器场景和模拟网关放在 [tests/e2e/](tests/e2e/)，`mise run test:e2e` 用 Python 标准库单独测试网关重试；需要 Playwright 的浏览器验收与性能测试单列，见下文与 [CI 说明](.github/workflows/ci.yml)。

`npm run test:chat` 使用打包后的 NSH Web、实际 Node bridge 和本机模拟网关，无需模型密钥。覆盖 1440×960 与 390×844 两种布局、回复内展开工具卡、图表缩放、源码切换、追问草稿与外链限制。可加 `-- --screenshot .nsh/chat.png` 生成示例截图。该测试还在独立浏览器环境模拟桌面 WebView 消息收发，原生窗口仍需在目标系统验证。

`npm run test:workspace` 在打包版 Web 上使用同一套本机服务，以示例数据填充初始工作区和会话列表。它通过键盘和点击检查资料引用、搜索预览、跨项目草稿隔离和窄屏导航。追加 `-- --screens .nsh/workspace` 可将工作台截图保存在本机。

Dogfood 用隔离的 HOME、临时模型配置和数据目录，需通过 `mise -E mini install --locked` 准备 Linux peri-mini runtime（`peri-swarm-mini`、`peri-swarm`、`peri-sandbox`、`pgboxdb`），保留 Mini 默认端口空闲。离线启动不读取个人模型密钥。测试走实际 Web 构建、Node 服务、Mini、PGBoxDB 和工具链，上游模型由确定性的回环服务扮演。默认将截图写入 `.nsh/dogfood/`。也可指定 `npm run dogfood -- --chromium /path/to/chromium --screens /path/to/output`。[验收脚本](tests/e2e/dogfood.py)会在聊天中展开工具卡，核对 Mini 实际读取的文件内容。

`npm run test:mini-team` 用受控模型和托管 Mini 走查 Markdown 模板建组、编辑职责、两级分派、侧栏实时任务、回报引用、刷新及移动端草稿。

按顺序运行 `test:mini-parallel` 和 `test:mini-dispatch`。前者让两个会话同时生成，验证定向回答、停止、刷新和同一 Quest 的并行分派。后者关掉所有页面，验证同成员排队、首席按需汇总、重开后的历史关联及后台提问。再运行 `test:mini-coordination`，验证原生工具追问、人工接管、双分支等待、返工复验、上级汇总证据、刷新恢复、验收暂停、重试和取消。加 `-- --screens /path/to/output` 可保存界面截图。这四个团队测试使用真实 Mini 与受控模型，不评估模型的自主规划能力。

### 使用真实模型走查

`npm run test:mini-live -- --brief /path/to/brief.txt` 在独立临时工作区启动真实的托管 Mini，创建软件团队，向 CEO 发送一次 UTF-8 需求，随后只观察任务回执。可加 `--chromium /path/to/chromium` 和 `--timeout 1200`。先按上述步骤完成构建与环境准备。此命令需要显式设置以下环境变量，默认 CI 不运行。

| 变量 | 含义 |
| --- | --- |
| `PERI_LIVE_BASE_URL` | 支持工具调用的 Chat Completions 服务基础地址，使用 HTTPS 或本机回环 HTTP |
| `PERI_LIVE_MODEL` | 实际模型 ID |
| `PERI_LIVE_API_KEY` | 该服务的访问密钥，使用临时环境变量传入，避免写入仓库 |

脚本将需求交给所配置的服务，可能产生费用并执行 Mini 工具。请使用可信服务和隔离环境，输入不含敏感数据的需求。脚本不会代答、批准、指定成员或传入预设模型回复。它报告实际任务、追问和返工次数，遇到需要人工处理的情况时停止。临时工作区退出后清理。需要保留交付物时，请在正常工作台中运行。

用同一套环境依次运行 `test:mini-workspace` 和 `test:mini-git`。前者验证项目设置、显示名保存、备份、两轮对话、资料引用、搜索、导出、归档恢复和重新编辑。后者从临时 Git 仓库的独立工作树回读随机写入的文件内容。两项均支持 `-- --chromium /path/to/chromium`。Git 测试使用临时 HOME 和本地文件传输。

### 第三方插件验收

[可选脚本](tests/e2e/mini_mcp.py)用真实市场和托管 Mini 搜索、安装并配置三个 npm 插件。在聊天中编码和解码随机文本、导出 CSS 色板，展开工具卡核对结果和参数，再刷新并重新打开同一会话复核。最后在窄屏逐个卸载，确认新聊天找不到这些工具。调用顺序由本机回环模型指定。

这项测试不在默认 CI 中运行。请先完成 Web 构建并准备上述浏览器和 Mini 环境，确保能访问两个市场。插件以当前用户身份运行，执行前请核实以下包及其依赖，在隔离环境中准备专用缓存。验收时 npx 只使用该缓存。

```sh
cache_dir="$(mktemp -d)"
npm install --prefix "$cache_dir/deps" --cache "$cache_dir/npm" --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org base64-forge-mcp@1.0.3 color-forge-mcp@1.0.3 base64hub-mcp@1.1.0
mise -E mini exec -- npm run test:mini-mcp -- --npm-cache "$cache_dir/npm" --screens .nsh/mcp
```

### 长会话性能测试

装好上述 Playwright、Chromium 后，在本目录执行以下命令。可追加 `--chromium /path/to/chromium` 选择现有的 Chromium。

```sh
mise run build
mise run perf:history -- --messages 12000 --runs 3
mise run perf:heap -- --jumps 256
```

每轮使用独立的浏览器、临时工作区和真实 Node 服务。测试网关模拟 Managed Agents 的分页和事件流，默认单会话包含 6,000 对问答，另有 600 对工具调用与结果。脚本核对网关投递顺序、页面内实际可见的记录、搜索和一次后续发送。默认在 `.nsh/long-history/` 输出截图和 `metrics.json`，每次重跑请指定不同的 `--out` 目录以保留旧结果。

打开会话只取最新一页。每页按约 64 个上游条目分组，工具输入输出也占条目，单个超长回合保持完整。前端保留最多三页阅读窗口，另留尾页接收新回合。切换会话会取消旧请求。搜索只返回命中数、当前命中所在的一页和页内位置。首次查找需要本机 Node 服务扫描会话，缓存超出预算或失效后会重新扫描。完整导出仅在主动分享时读取，预览按页展示。

固定数据和 1440×960 视口下，脚本检查首屏上游读取量、往返翻页边界、查找目标、可见记录连续性、挂载行数和后续发送。帧间隔与耗时供同机对照。内存测试先预热，再交替换词、循环跳转、关窗重开，比较强制回收后的 JS 堆、后备存储、DOM 和监听器数量。默认输出 `.nsh/heap-history/heap.json`。
