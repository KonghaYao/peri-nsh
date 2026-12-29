# 在运行中的工作台安装 TSX 插件

用 GitHub 分发时，用户输入 `owner/repo#系列名` 即可定位插件。安装、自动更新与失败回退见[GitHub 插件使用指南](github-extensions.md)。也可在离线环境中使用本机目录安装。

以下以本机目录中的[审阅插件](../examples/review/Review.tsx)为例。从侧栏或「更多」打开「界面插件」。确认安装「审阅助手」后，宽屏标题栏会出现「审阅清单」，窄屏可从插件列表打开。点击面板中的计数按钮会更新数字。「加入审阅提示」只追加当前草稿，不发送消息。插件还可提供 `core.review` 的替代提示，由用户明确选择后在当前窗口生效。

Web 和桌面分别记录安装状态。两端接受**同一份**官方 NSH 签名包，目录只负责提供候选版本。放入文件后点「刷新清单」即可，无需刷新网页、重启进程或重新构建宿主。隐藏入口仅影响本窗口，卸载会移除该客户端的入口并保留分发目录中的原包。

**只安装已审查的代码。** 插件与工作台共享执行环境，签名确认来源，不能限制插件读写客户端数据。客户端在本机验签。使用 GitHub 来源会访问公开仓库的发行记录和附件。示例只在用户发送时才沿聊天流程提交草稿。其他插件的行为取决于其代码。私钥留在签名端，不能放入应用、项目或分发目录。

## 用官方 CLI 发行一个插件

在仓库根目录按 [README](../README.md) 安装锁定工具及 npm 依赖，确保 `nsh` 0.11.0、Node.js 24 和 Python 3 可用。以下命令适用于已激活 mise 的 Linux shell。临时密钥仅供演示。

```sh
D=$(mktemp -d)
mkdir -m 700 "$D/keys" "$D/inbox"
nsh keygen "$D/keys/root"
nsh keygen "$D/keys/release"
nsh certify --root "$D/keys/root.secret" --key "$D/keys/release.pub" \
  --apps dev.example.review -o "$D/keys/release.cert"
nsh publish examples/review --extension --host dev.peri-code.workspace \
  --api 1.0 --build 1 --source-map none \
  --key "$D/keys/release.secret" --cert "$D/keys/release.cert" \
  --out "$D/review-1.nshpkg"
nsh verify "$D/review-1.nshpkg" --root "$D/keys/root.pub"
```

[示例源码](../examples/review/Review.tsx) 只依赖 NSH 和 [PeriUiApi 类型](../src/extensions/api.d.ts)。默认导出的激活函数调用一次 `api.register`，返回注销函数。入口和面板使用稳定的局部 ID，面板用 `api.ui.Button` 和 NSH `signal` 创建交互。面板关闭、切换工作区或卸载后，旧回调不能继续追加草稿。更新时递增 `--build`，保留包 ID、宿主 ID 和 API 版本。

## 开发者通过 GitHub Actions 发布

同一个公开仓库可以维护多个发布系列。每个系列使用一个固定的包 ID、源码目录和标签前缀，独立递增 `nsh.json` 中的 `version`（`X.Y.Z`）与 `build`（正整数）。Peri 按标签中的版本号查找最新发行版，NSH 根据已签名清单中的构建号判断能否升级。修复失败版本时请发布更高的版本和构建号，保留已发布的标签与附件。

| 用户输入 | 源码与包 ID | 标签示例 | 安装包 |
| --- | --- | --- | --- |
| `owner/repo#review` | [审阅助手](../examples/github/review/) · `dev.example.review` | `review-v1.0.1` | `review.nshpkg` |
| `owner/repo#notes` | [笔记助手](../examples/github/notes/) · `dev.example.notes` | `notes-v1.0.1` | `notes.nshpkg` |

本地审阅示例与 GitHub 审阅示例共用 ID。请在独立的测试配置下分别验证，避免同一构建号对应两个包。自己的插件应使用独有的 ID，并保持 `nsh.json` 和 `api.register` 一致。

### 配置签名

在可信发布机的仓库外生成两个独立的密钥对。发布密钥签署安装包，更新密钥签署清单。

```sh
umask 077
K="$HOME/peri-publisher"
mkdir -m 700 "$K"
nsh keygen "$K/release"
nsh keygen "$K/update"
```

把 `release.pub` 传到离线根密钥所在的目录，核对来源后执行以下命令。首次创建信任根才运行第一行。证书只授权两个示例 ID，独立发布者可以各自申请仅覆盖自己 ID 的证书。

```sh
nsh keygen root
nsh certify --root root.secret --key release.pub --days 365 \
  --apps dev.example.review --apps dev.example.notes -o release.cert
```

让 `root.secret` 始终离线，只把 `root.pub` 和 `release.cert` 送回发布机的 `$K`。在仓库的 **Settings → Environments → plugin-release** 中为[生产发布工作流](../.github/workflows/plugin-publish.yml)配置下列 secrets，值为相应文件的**完整原文**，保留证书的 JSON 格式。建议在该环境中限制部署分支并要求人工审批。宿主维护者只需从可信渠道取得两把公钥。

| Secret | 文件 | 用途 |
| --- | --- | --- |
| `NSH_RELEASE_SECRET` | `release.secret` | 签署插件包 |
| `NSH_RELEASE_CERT` | `release.cert` | 证明发布密钥的授权范围及签名有效期 |
| `NSH_UPDATE_SECRET` | `update.secret` | 签署更新清单 |
| `NSH_ROOT_PUBLIC` | `root.pub` | 验证包证书 |
| `NSH_UPDATE_PUBLIC` | `update.pub` | 验证更新清单 |

### 发布一个系列

1. 提交并审查 `examples/github/<series>/` 中的改动。系列名以小写字母或数字开头，可包含小写字母、数字、点、下划线和短横线，最长 64 个字符。
2. 合入默认分支后，在 GitHub Actions 手动运行 **Publish NSH plugin**，选择默认分支并将 `series` 设为 `review` 或 `notes`。每次只发布一个系列。工作流仅在默认分支执行，需要创建 GitHub Release 的权限，使用 `--latest=false` 保留宿主自己的 Latest 标记。
3. 在仓库 Releases 页核对标签和三个附件。以 `review-v1.0.1` 为例，`latest.json`、`latest.json.sig` 和 `review.nshpkg` 都保存在该标签的 Release 下。签名清单内的包地址固定为 `https://github.com/owner/repo/releases/download/review-v1.0.1/review.nshpkg`。后续发布其他系列不会改变这个地址。

[打包脚本](../scripts/plugin-release.py)依次调用官方 `nsh publish --extension`、`nsh verify` 和 `nsh update-manifest`。生产流程从源码读取版本和构建号，只在全部签名成功后复制三个附件。可用下列命令在发布机本地预检，把 `owner/repo` 替换为实际仓库名。该命令只生成附件，不会上传。

```sh
OUT=$(mktemp -d)
python3 scripts/plugin-release.py --repo owner/repo --series review \
  --plugin examples/github/review --keys "$K" --out "$OUT"
```

[双端验收工作流](../.github/workflows/plugin-live.yml)使用一次性测试密钥和独立系列发布预发行版。仅测试时传入 `--demo-build`，它会附带两把测试公钥。构建 3 通过验签后在注册前主动抛错，用于验证两个宿主能保留构建 2 并继续升级到构建 4。生产环境不要信任测试公钥。

### 轮换与撤销

- 轮换发布密钥时，用原根密钥签发新证书，同时更换 `NSH_RELEASE_SECRET` 和 `NSH_RELEASE_CERT`。保留根公钥与更新公钥时，插件升级无需重新发行宿主。证书到期限制新签名，已在有效期内签名的包仍可验证。
- 用离线根密钥执行 `nsh revoke` 签发撤销列表。可以按发布密钥 ID 或包标识撤销。指定 `--package` 时使用 `nsh verify` 输出的 SHA-256，它与 GitHub 附件的压缩文件摘要可能不同。后续列表用 `--extend` 保留旧条目并提高序号。通过 [`PERI_EXTENSION_REVOCATIONS`](environment-variables.md) 向本机服务提供列表，服务按 NSH 的规则验签并处理序号。该文件需由运营方分发更新，不能远程停掉已运行的代码，也不会清除桌面端已保存的包。
- 更换根公钥时，更新本机服务配置并重新发行内嵌该根的桌面宿主。更换清单公钥时，需要通过可信渠道更新服务端配置。桌面直接使用 NSH 下载时还需更新宿主内置的清单公钥，也可将该系列配置为由本机服务验签下载。客户端不会自动信任 Release 附带的新公钥。

## 首次准备支持插件的宿主

本机服务使用 [`peri-nsh-extension`](../tools/nsh-extension/) 调用官方 Rust 库。源码部署时准备 Rust 1.97 或更新版本，在仓库根目录执行一次 `npm run build:extensions`。已有随服务分发的可执行文件时，可通过 `PERI_EXTENSION_HELPER` 指定其绝对路径，运行时无需 Rust 工具链。以下命令接续本地 CLI 示例。

```sh
export PERI_EXTENSION_DIR="$D/inbox"
export PERI_EXTENSION_ROOT="$D/keys/root.pub"
mise run build
npm run package:desktop -- --target linux -o "$D/product"
```

Web 构建会给官方发布产物添加加载入口。直接使用 `nsh dev` 只适合预览。桌面打包脚本在临时目录把根公钥写入 NSH 配置，产物不含插件或私钥。如需桌面原生检查和下载 GitHub 更新，在首次打包前另设 `PERI_EXTENSION_UPDATE_KEY`，指向对应的 `update.pub` 绝对路径。macOS 打包入口为 `bash scripts/package-macos.sh`，本次实测覆盖 Linux。

按[本机服务说明](../bridge/README.md)准备 Mini。使用同一个终端环境，选择下列启动方式之一，把工作目录替换为现有路径。外接 Mini 时配置相应的服务地址和密钥，托管模式按 README 使用 `mise -E mini exec --` 前缀。

```sh
# Web
npm start -- --cwd /path/to/project
# 或启动桌面客户端
node bridge/server.mjs --desktop "$D/product/Peri/Peri" --launch --cwd /path/to/project
```

1. 启动时保持目录为空，完成配对并写入一段草稿。
2. 从保留 `D` 的 shell 执行 `cp "$D/review-1.nshpkg" "$D/inbox/"`。打开「界面插件」并刷新清单，核对 ID、构建号和 SHA-256，再选择「安装并启用」。
3. 打开「审阅清单」，点击计数并追加提示。另一端使用相同目录和原包，独立确认安装。
4. 新版本放入同一目录，刷新清单后确认更新。失败时先刷新清单，检查当前启用的构建号。可撤回替代提示或选择「卸载…」。桌面重新激活旧版本时，当前窗口的首页替代项可能需要重新选择。

## 加载与恢复

| 环节 | 实现 |
| --- | --- |
| 发现 | 本机服务从本地目录中为每个 ID 选取最高构建，目录最多 32 个包。对于 GitHub 来源，服务将仓库和系列解析为具体 Release，并管理订阅、用户策略与失败记录。 |
| 清单与安装包 | [服务适配器](../bridge/extensions/official.mjs) 调用官方 `nsh-updater` 的 `extension_feed` 和 `check_extension` 校验清单签名、ID、构建和兼容性，`Download` 核对包大小与下载摘要。经服务加载的包和解压后的内容各限 4 MiB。官方 `nsh-package` 的 `TrustStore::verify` 校验证书、撤销列表、签名与文件摘要。服务核对宿主、API 和允许的插件内容。 |
| Web | NSH 0.11.0 的根路径 linked Web 产物保留原应用入口及分块。服务解析包中 `bundle.js` 的静态导入，映射到工作台已加载的 `nsh` 与 `nsh:rt` 模块。浏览器在原播放器内导入一次性同源模块，地址有效期 60 秒。激活并确认写入成功后才替换旧注册。 |
| Web 持久化 | 用户配置目录 `$XDG_CONFIG_HOME/peri-nsh/extensions/` 下的 `web.json` 和 `packages/` 按用户共享，缺省基目录为 `~/.config`。配对后重新校验并恢复。新版本激活成功后，服务才将 `TrustStore::accept` 生成的状态与安装记录一并提交。卸载保留已接受的最高构建号，拒绝降级和同号换包。 |
| 桌面 | [Desktop.tsx](../Desktop.tsx) 使用官方 `nsh/updater` 的 `checkForExtension` 和 `downloadExtension` 检查并下载使用内置更新公钥的 GitHub 包。本地包、按来源单独配置公钥或启用撤销列表时，服务验签后传递原始包字节。两条路径都交给官方 `nsh/extensions` 使用内置根公钥安装，NSH 管理启动恢复和失败回退。 |

P0 支持包含 JS 源码的 NSHP v2 单模块 UI 包，不支持附带资源、额外能力或运行时分块。Web 仅支持当前宿主已有的具名导入，不解析任意 URL、外部依赖或动态导入。升级 NSH 时需复核生成文件、模块名称和输出格式。压缩包由官方 Rust 库处理。

## 验证安装时无需重建宿主

先按上文准备 `peri-nsh-extension`，再另开一个干净的测试目录。需要 Python Playwright 及 Chromium、Pillow（含 X11 支持）、GTK4、Xvfb、xauth、xdotool 和中文字体。若使用本机 Chromium，可向 `web.py` 追加 `--chromium /path/to/chromium`。自动化测试不需要在线模型。

```sh
D=$(mktemp -d)
mkdir -m 700 "$D/keys" "$D/inbox"
nsh keygen "$D/keys/root"
nsh keygen "$D/keys/release"
nsh certify --root "$D/keys/root.secret" --key "$D/keys/release.pub" \
  --apps dev.example.review -o "$D/keys/release.cert"
export PERI_EXTENSION_ROOT="$D/keys/root.pub"
export PERI_EXTENSION_DIR="$D/inbox"

# 两个产品宿主和独立的 GTK 测试窗口各打包一次
mise run build
npm run package:desktop -- --target linux -o "$D/product"
python3 tests/extensions/desktop/run.py build --root "$PERI_EXTENSION_ROOT" --out "$D/desktop"
find .nsh/out/Peri "$D/product" -type f -exec sha256sum {} + > "$D/frozen.sha256"

# 宿主封存后才发行插件。已有上述宿主和签名密钥时可直接从这里开始。
python3 tests/extensions/packages.py --keys "$D/keys" --out "$D/packages"
python3 tests/extensions/web.py --root "$PERI_EXTENSION_ROOT" \
  --packages "$D/packages" --out "$D/web"
xvfb-run -a python3 tests/extensions/desktop/run.py test --out "$D/desktop" \
  --web-result "$D/web/web.json" \
  --v1 "$D/packages/review-1.nshpkg" --v2 "$D/packages/review-2.nshpkg"
sha256sum --quiet -c "$D/frozen.sha256"
```

`packages.py` 分别签发原始示例、修改计数文案并提供首页替代项的构建 2、故意在激活时抛错的构建 3。Web 在临时配置下使用真实 bridge 和空历史替身。测试逐步核对原编辑器节点、播放器文档和加载函数，并统计主文档加载次数。桌面测试在启动前对照 `web.json` 检查前两个安装包的文件 SHA-256，不一致会直接失败。独立 GTK 测试窗口使用产品的原生加载器和注册表，通过回环服务获取原包，检查同一进程中的点击、草稿和卸载。结果保存在 `$D/desktop/evidence/result.json`。

完整桌面工作台按上面的启动和安装步骤复测，依次拷入构建 1、2、3。构建 3 失败后重新打开面板，点击计数仍应显示「已复核 1 项」。卸载后确认原草稿保留。最后再次运行 `sha256sum --quiet -c "$D/frozen.sha256"`。

### 实际构建截图

以下是本次本机验证的窗口局部截图。两端通过真实 bridge 配对，使用空历史替身，不连接在线模型。Web 使用 Playwright 驱动 Chromium，视口 1440 × 960。桌面使用 Xvfb 和 xdotool 驱动 1365 × 900 的完整 Linux GTK 工作台。

| Web 安装构建 1 后点击计数 | Linux 构建 3 失败后继续使用构建 2 |
| --- | --- |
| ![Web 已检查 1 项](verification/extensions/web.png) | ![桌面已复核 1 项](verification/extensions/linux.png) |

![Linux 清单提示更新未完成，仍启用构建 2](verification/extensions/rollback.png)

### 合入新版工作台后的本机验收

使用 NSH 0.11.0（02c8f4f）单独签发以下三个构建。先在 Chromium 158 的 Web 发布版中安装，再从同一目录向 Linux GTK 产品提供原包。签发时会生成新签名，请在同一轮内比对摘要。

| 构建 | SHA-256 | 两端观察结果 |
| --- | --- | --- |
| 1 | `9678556c504108fb8363c35f893d2e0ef47b8d6fbc9026ee5e6d7f693c76930a` | 运行中安装，打开面板并计数 |
| 2 | `deea1feeb84c1cc46779d7be90f9c9b96c7cc56c123f3db038d048435d3ffe5a` | 更新后显示「已复核」，可选择替代首页提示 |
| 3 | `07d98b8af436e6398846a5d9ac59dea84c8623cc6db3709db49edd4a3a6f7bd1` | 激活失败，重新打开构建 2 后计数仍可用 |

Web 只加载一次主文档，播放器文档、导入函数和编辑器保持不变。Linux 使用官方全功能预编译运行器，在同一个工作台进程中完成配对、安装、更新、回退和卸载。卸载后两端草稿均保留。验收前后逐一核对了 247 个 Web 文件和 13 个 Linux 发行文件，SHA-256 均未变化。桌面重新激活旧构建时，窗口内选择的首页替代提示会回到默认值，可重新选择。

本轮覆盖本地分发目录。GitHub Releases 的下载和更新由独立的回放流程验证。未测试 macOS 或 Windows。
