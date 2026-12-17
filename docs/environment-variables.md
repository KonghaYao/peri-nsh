# NSH 客户端环境变量控制表

本表是 Peri NSH 客户端本机服务读取的具名环境变量入口。现行行为以 `bridge/` 代码、契约测试和 `mise` 配置为准；修改变量名、取值、缺省值或作用范围时，须在同一变更中更新本表。Mini 网关与独立 Sandbox 的部署变量仍由 [Peri 环境变量控制表](https://github.com/KonghaYao/peri/blob/main/docs/standards/environment-variables.md)维护。

| 变量 | 控制什么；有效值与缺省行为 | 消费入口 |
| --- | --- | --- |
| `PERI_NSH_MINI_URL` | 未设置时由启动器管理本机 Mini；指定 `http://127.0.0.1:端口` 后只接入已运行的 Mini，需同时提供 `PERI_SWARM_API_KEY`，不能与 `--offline` 同用。 | `bridge/mini.mjs` |
| `PERI_SWARM_API_KEY` | 外接 Mini 时的网关 Bearer 密钥，至少 16 个可见 ASCII 字节且不含空白。托管模式下由启动器首次启动生成并保存在 `PERI_MINI_DATA` 的 `env` 文件中。 | `bridge/mini.mjs`、Peri Mini supervisor |
| `PERI_MINI_DATA` | 托管 Mini 的专用状态目录，默认是 `~/.local/state/peri-mini`。自定义值须为绝对路径，不能是符号链接，也不应由其他组件共享。 | `bridge/mini.mjs`、Peri Mini supervisor |
| `PERI_NSH_MINI_SUPERVISOR` | 显式指定兼容 `mini.py` 的本机 supervisor 脚本绝对路径；未设置时从 `PATH` 中的 `peri-swarm-mini` 推导同一 mise runtime 的 `scripts/mini.py`。 | `bridge/mini.mjs` |
| `PERI_NSH_MCP_SETTINGS_PATH` | 可选，仅服务端读取：指向 Peri 全局 settings 的绝对路径（供开发/隔离验证使用）。相对路径或指向目录会在启动失败，不静默回退 `~/.peri/settings.json`。`PERI_SWARM_SETTINGS_JSON` 非空时该变量不生效。 | `bridge/mcp/settings.mjs` |
| `PERI_SWARM_SETTINGS_JSON` | 可选，仅服务端读取：非空时把该 JSON 作为只读内存 settings（`writable=false`，写请求返回 `403 mcp_config_read_only`），优先于 `PERI_NSH_MCP_SETTINGS_PATH`；可能包含秘密，服务端不记录、不回显。 | `bridge/mcp/settings.mjs` |

托管 Mini 依赖 `mise -E mini install --locked` 安装的 Peri Mini runtime（`peri-swarm-mini`、`peri-sandbox`、`pgboxdb`）；当前发布物仅覆盖 Linux x86_64 与 aarch64。其他平台使用 `PERI_NSH_MINI_URL` 接入已运行的 Mini。完整安装和排障命令见[工作台说明](../README.md)与[本机服务说明](../bridge/README.md)。
