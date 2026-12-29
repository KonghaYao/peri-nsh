# NSH 客户端环境变量控制表

本表是 Peri NSH 客户端本机服务读取的具名环境变量入口。现行行为以 `bridge/` 代码、契约测试和 `mise` 配置为准；修改变量名、取值、缺省值或作用范围时，须在同一变更中更新本表。Mini 网关与独立 Sandbox 的部署变量仍由 [Peri 环境变量控制表](https://github.com/KonghaYao/peri/blob/main/docs/standards/environment-variables.md)维护。

| 变量 | 控制什么；有效值与缺省行为 | 消费入口 |
| --- | --- | --- |
| `PERI_EXTENSION_DIR` | 可选，受信任的本机安装包目录绝对路径。与根公钥共同启用插件目录。最多 32 个普通 `.nshpkg` 文件，每个最多 4 MiB。 | `bridge/extensions/store.mjs` |
| `PERI_EXTENSION_ROOT` | 本机服务使用的 NSH 根公钥 `.pub` 绝对路径。桌面发行版在首次打包时嵌入该公钥，运行时仍需为服务设置同一公钥。未配置时普通桌面构建不启用插件。 | `bridge/extensions/store.mjs`、`scripts/package-desktop.mjs`、`scripts/package-macos.sh` |
| `PERI_EXTENSION_UPDATE_KEY` | 可信 NSH 清单公钥的 `.pub` 绝对路径。与根公钥一起启用 GitHub 安装。桌面首次打包时用同一公钥启用官方运行时更新源。 | `bridge/extensions/official.mjs`、`scripts/package-desktop.mjs` |
| `PERI_EXTENSION_SOURCES` | 可选，受控 JSON 文件绝对路径，按规范化的 `Owner/repo#name` 映射到清单公钥绝对路径。指定的系列由本机服务验签和下载。未命中的系列使用默认清单公钥，缺少公钥时拒绝。 | `bridge/extensions/github.mjs` |
| `PERI_EXTENSION_PRERELEASES` | 默认跳过预发行版。仅设为 `1` 时也检查预发行版。始终忽略草稿。 | `bridge/extensions/github.mjs` |
| `PERI_EXTENSION_GITHUB_TOKEN` | 可选，仅本机服务请求 GitHub API 时使用。推荐公开仓库只读权限。不会转发到下载地址。默认匿名。 | `bridge/extensions/github.mjs` |
| `PERI_EXTENSION_CHECK_INTERVAL_MS` | 打开工作台时的检查间隔，默认 6 小时。正整数毫秒数，低于 1000 回到默认值，客户端上限 24 小时。只用于“仅通知”和“自动更新”。 | `bridge/extensions/subscriptions.mjs`、`src/extensions/catalog.ts` |
| `PERI_EXTENSION_HELPER` | 可选，官方库适配器的绝对路径。默认使用 `npm run build:extensions` 生成的 `tools/nsh-extension/target/release/peri-nsh-extension`（Windows 加 `.exe`）。 | `bridge/extensions/official.mjs` |
| `PERI_EXTENSION_REVOCATIONS` | 可选，NSH 签名撤销列表绝对路径。配置后经本机服务校验下载包。此项不撤回已经运行的代码。 | `bridge/extensions/official.mjs`、`tools/nsh-extension/` |
| `PERI_NSH_CLI` | 可选，桌面打包使用的官方 NSH 0.11.0 可执行文件绝对路径。默认使用 `PATH` 中的 `nsh`。 | `scripts/package-desktop.mjs` |
| `PERI_NSH_MINI_URL` | 未设置时由启动器管理本机 Mini；指定 `http://127.0.0.1:端口` 后只接入已运行的 Mini，需同时提供 `PERI_SWARM_API_KEY`，不能与 `--offline` 同用。 | `bridge/mini.mjs` |
| `PERI_SWARM_API_KEY` | 外接 Mini 时的网关 Bearer 密钥，至少 16 个可见 ASCII 字节且不含空白。托管模式下由启动器首次启动生成并保存在 `PERI_MINI_DATA` 的 `env` 文件中。 | `bridge/mini.mjs`、Peri Mini supervisor |
| `PERI_MINI_DATA` | 托管 Mini 的专用状态目录，默认是 `~/.local/state/peri-mini`。自定义值须为绝对路径，不能是符号链接，也不应由其他组件共享。 | `bridge/mini.mjs`、Peri Mini supervisor |
| `PERI_NSH_MINI_SUPERVISOR` | 显式指定兼容 `mini.py` 的本机 supervisor 脚本绝对路径；未设置时从 `PATH` 中的 `peri-swarm-mini` 推导同一 mise runtime 的 `scripts/mini.py`。 | `bridge/mini.mjs` |
| `PERI_NSH_MCP_SETTINGS_PATH` | 可选，仅服务端读取：指向 Peri 全局 settings 的绝对路径（供开发/隔离验证使用）。相对路径或指向目录会在启动失败，不静默回退 `~/.peri/settings.json`。`PERI_SWARM_SETTINGS_JSON` 非空时该变量不生效。 | `bridge/mcp/settings.mjs` |
| `PERI_SWARM_SETTINGS_JSON` | 可选，仅服务端读取：非空时把该 JSON 作为只读内存 settings（`writable=false`，写请求返回 `403 mcp_config_read_only`），优先于 `PERI_NSH_MCP_SETTINGS_PATH`；可能包含秘密，服务端不记录、不回显。 | `bridge/mcp/settings.mjs` |

托管 Mini 依赖 `mise -E mini install --locked` 安装的 Peri Mini runtime（`peri-swarm-mini`、`peri-sandbox`、`pgboxdb`）；当前发布物仅覆盖 Linux x86_64 与 aarch64。其他平台使用 `PERI_NSH_MINI_URL` 接入已运行的 Mini。完整安装和排障命令见[工作台说明](../README.md)与[本机服务说明](../bridge/README.md)。
