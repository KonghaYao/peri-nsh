# 从 GitHub 安装和更新界面插件

插件作者把每个版本的签名包和清单发布到自己仓库的 **GitHub Releases**。一个仓库可以存放多个插件。工作台按 Git 标签中的系列名定位包，例如 `review-v1.2.0` 属于 `review` 系列。修改 Release 的显示标题不影响用户订阅。发布者的配置见[开发者发布流程](extensions.md#开发者通过-github-actions-发布)。

## 用户操作

打开「界面插件 → 从 GitHub 安装」，填入来源并点击「查找插件」。核对来源、包 ID、版本、构建号和 SHA-256，选择更新偏好，再点击「安装并启用」。每个客户端独立确认。**只使用已审查的插件**，插件和工作台共享执行权限。

| 输入 | 结果 |
| --- | --- |
| `owner/repo#review` | 安装 review 系列的最新可用发行版 |
| `owner/repo` | 多个系列时列出选项，只有一个时直接显示确认页 |
| `owner/repo#notes@1.0.2` | 安装并固定指定版本，不能降到已接受的构建号以下 |

- **仅通知** 是默认选项。工作台提示有新版本后，在「界面插件」中确认更新。
- **自动更新** 在工作台空闲时尝试更新。启动配对后首次检查最多等待 30 秒，繁忙时顺延。之后默认每 6 小时检查一次。关闭客户端后不会在后台更新。
- **手动检查** 只响应「检查更新」。**固定版本** 跳过检查。在插件列表中可随时更改偏好，解除固定后按原系列继续订阅。
- 下载、验签或兼容性检查失败时保留当前版本。激活失败会记录失败包摘要，自动检查跳过这个包。用户可以手动重试，也可以等作者发布新构建。卸载删除本客户端的订阅并保留防降级记录。

```mermaid
flowchart TD
  A["输入 owner/repo#name 或触发订阅检查"] --> B["本机服务定位系列和版本"]
  B --> C{"NSH 验签并发现可用构建"}
  C -->|否| D["保持当前版本"]
  C -->|是| E{"更新偏好"}
  E -->|首次安装或需确认| F["用户核对并确认"]
  E -->|自动且空闲| G["下载并验证签名包"]
  F --> G
  G --> H{"试运行成功"}
  H -->|是| I["启用新版本并保存订阅"]
  H -->|否| J["保留旧版并记录失败摘要"]
  J --> K["后续新构建重新检查"]
  K --> B
```

## 宿主首次配置

从可信渠道核对包根公钥和更新清单公钥。只把公钥装入宿主，禁止把发布私钥复制到运行环境。下面使用项目锁定的 NSH 0.11.0，并假定已按[本机服务说明](../bridge/README.md)准备好开发环境。

```sh
export PERI_EXTENSION_ROOT=/absolute/trusted/root.pub
export PERI_EXTENSION_UPDATE_KEY=/absolute/trusted/update.pub
npm ci --ignore-scripts
npm run build:extensions
mise run build
npm run package:desktop -- --target linux -o "$HOME/peri-release"
```

仅首次发行宿主时需要上面的打包步骤。适配器用 Rust 1.97+ 编译，也可以直接部署可执行文件。启动本机服务时仍须设置相同的公钥路径。只从 GitHub 安装时无需本地插件目录。Web 使用发布目录，桌面使用已打包的应用，按[启动方式](extensions.md#首次准备支持插件的宿主)连接。安装、升级和回退期间不需要再构建宿主。

| 职责 | 实现与存储 |
| --- | --- |
| 发布与索引 | GitHub Releases 保存 `latest.json`、`latest.json.sig`、`<name>.nshpkg`。只支持公开仓库。默认跳过草稿和预发行版。按数字版本排序，不依赖仓库级 Latest。 |
| 订阅 | 本机服务记住 GitHub 的仓库和所有者数字 ID，绑定系列与插件 ID。仓库转移、改名、替换 ID 时停止自动跟随。每个来源使用本机配置信任的清单公钥。 |
| 桌面 | 内置清单公钥对应的来源使用 NSH 的 `checkForExtension`、`downloadExtension` 和 `Extensions.install(id)`。NSH 管理包存储与恢复。本机服务的 `desktop.json` 保存订阅和失败记录。 |
| Web | 本机服务用官方 `nsh-updater` 和 `nsh-package` 验签并提供同源模块。原播放器在新插件激活并保存成功后切换注册。已接受原包在 `packages/`，订阅、版本和信任状态在 `web.json`。 |

上述本机服务文件位于 `$XDG_CONFIG_HOME/peri-nsh/extensions/`，缺省为 `~/.config/peri-nsh/extensions/`。用户可以在没有网络时继续使用缓存的插件。网络恢复后按策略继续检查。

### 独立发布方

若另一发布者使用自己的清单签名密钥，由管理员把 `PERI_EXTENSION_SOURCES` 指向本机 JSON 文件的绝对路径。键使用 GitHub 返回的仓库大小写，省略版本后缀。该映射只选择清单公钥，包仍须由宿主已信任的根授权。

```json
{
  "Example/addons#review": "/absolute/trusted/review-update.pub",
  "Example/addons#notes": "/absolute/trusted/notes-update.pub"
}
```

单独指定公钥或启用签名撤销列表时，桌面也经本机服务调用官方库验证并下载，再用 `Extensions.install(bytes)` 加载原包。未配置默认清单公钥时，只有明确指定公钥的系列可安装。若 GitHub API 限流，可以给本机服务设置仅限公开仓库读取的 `PERI_EXTENSION_GITHUB_TOKEN`。完整选项见[环境变量表](environment-variables.md)。

## 体验已发布的两个测试插件

[审阅](https://github.com/KonghaYao/peri-nsh/releases/tag/p0-review-v1.0.4)和[笔记](https://github.com/KonghaYao/peri-nsh/releases/tag/p0-notes-v1.0.4)是本仓库的两个公开预发行系列。只在隔离的测试配置下使用。可在上面的首次配置步骤中用以下三行替换公钥设置，首次打包及运行本机服务时都保留这些变量。

```sh
export PERI_EXTENSION_ROOT="$PWD/tests/extensions/github/keys/root.pub"
export PERI_EXTENSION_UPDATE_KEY="$PWD/tests/extensions/github/keys/update.pub"
export PERI_EXTENSION_PRERELEASES=1
```

在两个客户端分别输入 `KonghaYao/peri-nsh#p0-review` 和 `KonghaYao/peri-nsh#p0-notes` 即可安装最新测试版。若想看自动更新，先在干净环境里安装带 `@1.0.1` 的版本，改选「自动更新」并关闭面板。工作台会直接更新到最新版本。仅在需要单独复现激活失败时手动选择 `@1.0.3`，且已安装的必须是更早的构建。

## 复现双端发布验收

[首次实测](https://github.com/KonghaYao/peri-nsh/actions/runs/51496320486)从已发布的 1.0.1 开始，按以下顺序实际发布后续版本。日常回归使用[只读回放工作流](../.github/workflows/plugin-replay.yml)。它只在测试进程内按阶段过滤 GitHub 返回的 Release 列表，所有清单、签名和安装包仍从原始公开地址下载。回放使用代码库中固定的测试公钥，不创建、删除或修改 Release。

在专用测试仓库中手动启动 [Live extension releases](../.github/workflows/plugin-live.yml) 并勾选 `publish`。每次运行会创建两个独立系列、每系列四个公开预发行版，使用一次性测试密钥，不更改应用 Latest。该操作会在仓库中保留八个标签及其附件。**不要将测试密钥加入生产宿主**。

工作流在首轮安装前封存 Web 和 Linux GTK 发行版，用真实本机服务配对，空历史替身只替代模型会话。每个阶段都在同一个 Chromium 文档和 GTK 进程中检查两个插件的按钮、计数和草稿。仅在两端都通过后才发布下一阶段。最后比较宿主目录中每个文件的 SHA-256。报告、截图和校验清单位于运行记录的 `extension-evidence`。

| 发布构建 | 预期两端运行构建 | 验收目标 |
| --- | --- | --- |
| 1 | 1 | 分别输入两个来源并开启自动更新 |
| 2 | 2 | 不操作更新按钮，等待两端自动切换 |
| 3 | 2 | 签名正确，但激活抛错。验证旧入口、草稿和失败记录 |
| 4 | 4 | 两个系列都恢复自动更新，清除失败标记 |
