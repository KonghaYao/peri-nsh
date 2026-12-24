# 在运行中的工作台安装 TSX 插件

从侧栏或「更多」打开「界面插件」。确认安装「审阅助手」后，宽屏标题栏会出现「审阅清单」，窄屏可从插件列表打开。点击面板中的计数按钮会更新数字。「加入审阅提示」只追加当前草稿，不发送消息。插件还可提供 `core.review` 的替代提示，由用户明确选择后在当前窗口生效。

Web 和桌面分别记录安装状态。两端接受**同一份**官方 NSH 签名包，目录只负责提供候选版本。放入文件后点「刷新清单」即可，无需刷新网页、重启进程或重新构建宿主。隐藏入口仅影响本窗口，卸载会移除该客户端的入口并保留分发目录中的原包。

**只安装已审查的代码。** 插件与工作台共享执行环境，签名确认来源，不能限制插件读写客户端数据。安装和验签都在本机完成，不向市场、模型或外部服务上传安装包。示例只在用户发送时才沿聊天流程提交草稿。其他插件的行为取决于其代码。私钥留在签名端，不能放入应用、项目或分发目录。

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

## 首次准备支持插件的宿主

```sh
export PERI_EXTENSION_DIR="$D/inbox"
export PERI_EXTENSION_ROOT="$D/keys/root.pub"
npm run build
npm run package:desktop -- --target linux -o "$D/product"
```

Web 构建会给官方发布产物添加加载入口。直接使用 `nsh dev` 只适合预览。桌面打包脚本在临时目录把根公钥写入 NSH 配置，产物不含插件或私钥。更换桌面根公钥需重新发行宿主，在同一根下发布或更新插件不需要。macOS 打包入口为 `bash scripts/package-macos.sh`，本次实测覆盖 Linux。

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
| 发现和校验 | bridge 从指定目录选择每个 ID 的最高构建。最多 32 个包，单包及解压内容上限为 4 MiB。通过配对的客户端只提交摘要等标识。服务取快照，调用 `nsh verify`，再校验宿主、API 和源码摘要。可配置[签名撤销列表](environment-variables.md)。 |
| Web | NSH 0.11.0 的根路径 linked Web 产物保留原应用入口及分块。服务解析包中 `bundle.js` 的静态导入，映射到工作台已加载的 `nsh` 与 `nsh:rt` 模块。浏览器在原播放器内导入一次性同源模块，地址有效期 60 秒。激活并确认写入成功后才替换旧注册。 |
| Web 持久化 | 用户配置目录 `$XDG_CONFIG_HOME/peri-nsh/extensions/` 下的 `web.json` 和 `packages/` 按用户共享，缺省基目录为 `~/.config`。配对后重新校验并恢复。卸载保留已接受的最高构建号，拒绝降级和同号换包。 |
| 桌面 | 仅 [Desktop.tsx](../Desktop.tsx) 导入官方 `nsh/extensions`。加载器收到未改写的包字节，使用内置根公钥。NSH 管理安装、启动恢复和失败回退。bridge 撤销列表只作用于经它验签的包，不会自动终止已运行或已在桌面保存的插件。 |

P0 支持包含 JS 源码的 NSHP v2 单模块 UI 包，不支持附带资源、额外能力或运行时分块。Web 仅支持当前宿主已有的具名导入，不解析任意 URL、外部依赖或动态导入。升级 NSH 时需复核生成文件、模块名称和输出格式。使用压缩包需要支持 zstd 的 Node.js，建议使用仓库锁定版本。

## 验证安装时无需重建宿主

另开一个干净的测试目录。需要 Python Playwright 及 Chromium、Pillow（含 X11 支持）、GTK4、Xvfb、xauth、xdotool 和中文字体。若使用本机 Chromium，可向 `web.py` 追加 `--chromium /path/to/chromium`。自动化测试不需要在线模型。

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
npm run build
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
