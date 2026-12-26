import { expect, test, type App, type OpenOptions } from "nsh/test";
import { done, endpoint, frame, network, openWeb, payload, sent, started } from "./helpers";

// 可观察性边界（NSH 0.11 测试 API）：
// - viewStyle 解析 backgroundColor / opacity / effectiveOpacity，并可读取 cornerRadii / borderWidths / borderColors / boxShadow；
// - 选择器只能按 testID、accessibilityLabel、文本、role 定位，无法选中没有标签的容器 View。
// 因此 Dialog 卡片底色、toast 容器底色与代码块容器底色无法用公开测试 API 稳定钉住，
// 未写成断言；对应的可观察文本色、背景色与几何在下面各自钉住。

const inDialog = (dialog: string, label: string) => `role:dialog[${dialog}] >> label:${label}`;

function longTurn() {
  return network({
    ["POST " + endpoint + "send"]: {
      body: started,
      parts: [{ body: done("结束"), delay: 6000 }],
    },
  });
}

async function running(options: OpenOptions = {}) {
  const a = await openWeb({ ...options, network: longTurn() });
  await a.type("消息", "长任务");
  await a.press("发送");
  await a.waitFor("停止生成");
  return a;
}

function box(a: App, selector: string) {
  const layout = a.layout(selector);
  if (!layout) throw Error("未布局 " + selector);
  return layout;
}

const cancelCount = (a: App) => sent(a, "cancel").length;

test("主按钮、输入区与选中项的解析色", async () => {
  const a = await openWeb();
  expect(a.viewStyle("id:sidebar")?.backgroundColor).toBe("#fafafaff");

  expect(a.viewStyle("label:发送")).toMatchObject({
    backgroundColor: "#111111ff",
    opacity: 0.5,
    effectiveOpacity: 0.5,
  });
  await a.type("消息", "颜色契约");
  expect(a.viewStyle("label:发送")).toMatchObject({
    backgroundColor: "#111111ff",
    opacity: 1,
    effectiveOpacity: 1,
  });

  await a.press("个人设置");
  expect(a.viewStyle("label:本地显示名")?.backgroundColor).toBe("#fafafaff");
  expect(a.viewStyle("label:保存")?.backgroundColor).toBe("#111111ff");
  expect(a.spanStyle("id:settings-workspace >> text:保存")).toMatchObject({
    color: "#ffffffff",
    fontSize: 14,
    fontWeight: 400,
  });
  await a.keyboard.press("escape");

  await a.press("添加附件");
  await a.press("选择项目资料");
  const source = inDialog("选择文件和来源", "Native Shell");
  expect(a.viewStyle(source)?.backgroundColor).toBeUndefined();
  await a.press(source);
  expect(a.viewStyle(source)?.backgroundColor).toBe("#edededff");
  expect(a.viewStyle(inDialog("选择文件和来源", "完成 · 已选 1 项"))?.backgroundColor).toBe(
    "#111111ff",
  );
});

test("危险操作与项目标签的解析色，切换标签保持常规字重", async () => {
  const a = await openWeb();
  expect(a.spanStyle("text:最近聊天")).toMatchObject({ color: "#111111ff", fontWeight: 400 });
  expect(a.spanStyle("text:项目来源")).toMatchObject({ color: "#444444ff", fontWeight: 400 });
  await a.press("项目来源");
  expect(a.spanStyle("text:最近聊天")).toMatchObject({ color: "#444444ff", fontWeight: 400 });
  expect(a.spanStyle("text:项目来源")).toMatchObject({ color: "#111111ff", fontWeight: 400 });

  await a.press("项目选项");
  expect(a.spanStyle("text:移除项目")).toMatchObject({
    color: "#aa362aff",
    fontSize: 15,
    lineHeight: 21,
  });
  await a.press(inDialog("项目选项", "移除项目"));
  expect(a.viewStyle("label:确认移除项目")?.backgroundColor).toBe("#aa362aff");
  expect(a.spanStyle("text:确认移除项目")).toMatchObject({
    color: "#ffffffff",
    fontSize: 14,
    fontWeight: 400,
  });
});

test("用户气泡、链接、行内代码与代码块的解析样式", async () => {
  const answerText = "看[链接文字](https://example.com)和`inlineCode`。\n\n```ts\nconst answer = 42;\n```";
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: { body: started + done(answerText) },
    }),
  });
  await a.type("消息", "气泡文字");
  await a.submit("消息");
  await a.waitFor("复制回复");

  expect(a.viewStyle("id:user-bubble")?.backgroundColor).toBe("#111111ff");
  expect(a.viewStyle("id:reply-bubble")?.backgroundColor).toBe("#f3f3f3ff");
  expect(a.spanStyle("id:user-bubble >> text:气泡文字")).toMatchObject({
    color: "#ffffffff",
    fontSize: 16,
    lineHeight: 27,
  });
  expect(a.spanStyle("id:conversation >> text:看链接文字和inlineCode。")).toMatchObject({
    color: "#171717ff",
    fontSize: 16,
    lineHeight: 29,
    fontFamily: "Georgia, Songti SC, Noto Serif CJK SC, Source Han Serif SC, serif",
  });
  expect(a.spanStyle("id:conversation >> text:链接文字")).toMatchObject({
    color: "#245aa5ff",
    fontSize: 16,
    lineHeight: 29,
    underline: true,
  });
  expect(a.spanStyle("id:conversation >> text:inlineCode")).toMatchObject({
    color: "#171717ff",
    backgroundColor: "#fafafaff",
    fontSize: 13.5,
    fontFamily: "Menlo, ui-monospace, monospace",
  });
  // 代码块内容会按语法高亮着色（如 const 为 #8250dfff），token 色随高亮时机变化，只钉排版。
  expect(a.spanStyle("id:conversation >> text:const answer = 42;")).toMatchObject({
    fontSize: 13,
    lineHeight: 21,
    fontFamily: "Menlo, ui-monospace, monospace",
  });
});

test("Toast 文本色与贴底居中布局", async () => {
  const a = await openWeb();
  await a.type("消息", "/tools");
  await a.submit("消息");
  await a.waitFor("已移除，请用 /mcp");
  expect(a.spanStyle("text:已移除，请用 /mcp")).toMatchObject({ color: "#ffffffff", fontSize: 13 });
  const toast = box(a, "text:已移除，请用 /mcp");
  expect(toast.x + toast.width / 2).toBe(1365 / 2);
  expect(toast.y + toast.height).toBe(1022 - 40);
});

test("关键布局几何：侧栏、输入区、对话框、转录列与消息对齐", async () => {
  const a = await openWeb();
  expect(box(a, "id:sidebar")).toMatchObject({
    x: 0,
    y: 0,
    width: 280,
    height: 1022,
    hidden: false,
    clipped: false,
  });
  expect(box(a, "label:消息")).toMatchObject({ x: 451, width: 744, height: 52 });
  expect(box(a, "label:发送")).toMatchObject({ x: 1165, width: 40, height: 40 });

  await a.press("个人设置");
  // 页面紧邻侧栏，输入和操作共用右侧内容列。
  const page = { x: 280, y: 0, width: 1085, height: 1022, clipped: false, hidden: false };
  expect(box(a, "id:settings-workspace")).toMatchObject(page);
  const profile = box(a, "label:本地显示名");
  expect(profile).toMatchObject({ x: 431, width: 710, height: 46 });
  expect(box(a, "label:保存")).toMatchObject({ x: 1151, y: profile.y, width: 64, height: 46 });
  await a.keyboard.press("escape");

  await a.press("更多");
  await a.press(inDialog("更多", "新建项目"));
  expect(box(a, "id:project-workspace-form")).toMatchObject(page);
  expect(a.shows("role:dialog[更多]")).toBe(false);
  expect(box(a, "label:项目名称")).toMatchObject({ x: 439, width: 768, height: 46 });
  expect(box(a, "label:项目说明")).toMatchObject({ x: 439, width: 768, height: 126 });
  expect(box(a, "label:创建项目")).toMatchObject({ x: 1128, width: 79, height: 44 });
  await a.keyboard.press("escape");
  expect(a.shows("id:project-workspace-form")).toBe(false);

  await a.keyboard.press("mod+k");
  await a.waitFor("role:dialog[搜索]");
  // 搜索卡片宽 610：输入宽 570。
  expect(box(a, "label:搜索内容")).toMatchObject({ x: 398, width: 570, height: 46 });
  await a.keyboard.press("escape");

  await a.press("打开 架构审查报告");
  await a.waitFor("依赖检查完毕。");
  expect(box(a, "id:conversation")).toMatchObject({
    x: 302,
    y: 58,
    width: 1041,
    height: 878,
  });
  const conversation = box(a, "id:conversation");
  const reply = box(a, "id:conversation >> text:依赖检查完毕。");
  const user = box(a, "id:conversation >> text:请检查模块依赖");
  expect(conversation).toMatchObject({ x: 302, width: 1041, clipped: false });
  expect(reply).toMatchObject({ x: conversation.x + 16, height: 29 });
  expect(user.height).toBe(27);
  // 用户右对齐、回复左对齐，两侧内边距均为 16。
  expect(user.x + user.width).toBe(conversation.x + conversation.width - 16);
});

test("Accessibility 角色、名称、禁用与选中状态", async () => {
  const a = await openWeb();
  expect(a.accessibility("id:sidebar")).toMatchObject({
    role: "navigation",
    label: "工作台侧栏",
    name: "工作台侧栏",
    disabled: false,
    selected: false,
  });
  expect(a.accessibility("label:项目和会话")).toMatchObject({
    role: "list",
    label: "项目和会话",
    name: "项目和会话",
  });
  expect(a.accessibility("label:消息")).toMatchObject({
    label: "消息",
    name: "消息",
    disabled: false,
  });
  expect(a.accessibility("label:发送")).toMatchObject({
    role: "button",
    label: "发送",
    name: "发送",
    disabled: true,
  });
  await a.type("消息", "可发送");
  expect(a.accessibility("label:发送")).toMatchObject({ role: "button", disabled: false });

  expect(a.accessibility("label:最近聊天")?.selected).toBe(true);
  expect(a.accessibility("label:项目来源")?.selected).toBe(false);
  await a.press("项目来源");
  expect(a.accessibility("label:最近聊天")?.selected).toBe(false);
  expect(a.accessibility("label:项目来源")?.selected).toBe(true);
  await a.press("最近聊天");

  expect(a.accessibility("label:SuperAgent")?.selected).toBe(true);
  expect(a.accessibility("label:Math Agent")?.selected).toBe(false);
  await a.press("Math Agent");
  expect(a.accessibility("label:Math Agent")?.selected).toBe(true);
  expect(a.accessibility("label:SuperAgent")?.selected).toBe(false);
  await a.press("SuperAgent");

  await a.press("个人设置");
  expect(a.shows("role:dialog[个人设置]")).toBe(false);
  expect(a.accessibility("id:settings-workspace >> label:个人设置")).toMatchObject({
    role: "button",
    label: "个人设置",
    name: "个人设置",
    selected: true,
  });
  expect(a.accessibility("label:本地显示名")).toMatchObject({
    label: "本地显示名",
    name: "本地显示名",
  });
  expect(a.accessibility("id:settings-workspace >> label:返回工作区")).toMatchObject({
    role: "button",
    label: "返回工作区",
    name: "返回工作区",
  });
  await a.keyboard.press("escape");

  await a.press("打开 架构审查报告");
  await a.waitFor("依赖检查完毕。");
  expect(a.accessibility("label:查找当前聊天")).toMatchObject({
    role: "button",
    name: "查找当前聊天",
  });
  expect(a.accessibility("label:分享聊天")).toMatchObject({
    role: "button",
    name: "分享聊天",
  });
  expect(a.accessibility("label:聊天选项")).toMatchObject({
    role: "button",
    name: "聊天选项",
  });
  await a.keyboard.press("mod+f");
  await a.waitFor("查找聊天内容");
  expect(a.accessibility("label:上一个结果")).toMatchObject({
    role: "button",
    name: "上一个结果",
    disabled: true,
  });
  expect(a.accessibility("label:下一个结果")).toMatchObject({
    role: "button",
    name: "下一个结果",
    disabled: true,
  });
  expect(a.accessibility("label:关闭查找")).toMatchObject({
    role: "button",
    name: "关闭查找",
    disabled: false,
  });
  expect(a.viewStyle("label:上一个结果")).toMatchObject({ opacity: 0.5, effectiveOpacity: 0.5 });
});

test("授权弹窗的 alertdialog 语义与 Escape 拒绝本次请求", async () => {
  const permission = frame({
    type: "permission",
    requestId: "r1",
    title: "写入新文件",
    input: { path: "sample.txt" },
    options: [
      { id: "approve", name: "允许本次", kind: "allow_once" },
      { id: "deny", name: "拒绝本次", kind: "reject_once" },
    ],
  });
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body: started + permission,
        parts: [{ body: done("已拒绝"), delay: 6000 }],
      },
    }),
  });
  await a.type("消息", "写点东西");
  await a.press("发送");
  await a.waitFor("仅允许本次");
  expect(a.accessibility("role:alertdialog[Peri 请求你的授权]")).toMatchObject({
    role: "alertdialog",
    label: "Peri 请求你的授权",
    name: "Peri 请求你的授权",
  });
  expect(a.accessibility("label:拒绝本次请求")).toMatchObject({
    role: "button",
    name: "拒绝本次请求",
    disabled: false,
  });
  expect(a.accessibility("label:仅允许本次")).toMatchObject({
    role: "button",
    name: "仅允许本次",
    disabled: false,
  });
  expect(a.viewStyle("label:拒绝本次请求")?.backgroundColor).toBe("#111111ff");
  await a.keyboard.press("escape");
  await a.waitUntil(() => sent(a, "permission").length > 0);
  expect(payload(a, "permission")).toMatchObject({ requestId: "r1", optionId: "deny" });
  expect(a.shows("仅允许本次")).toBe(false);
  expect(sent(a, "cancel")).toHaveLength(0);
});

test("Escape 先关闭对话框，再停止生成", async () => {
  const a = await running();
  await a.press("更多");
  await a.waitFor("role:dialog[更多]");
  await a.keyboard.press("escape");
  expect(a.shows("role:dialog[更多]")).toBe(false);
  expect(a.shows("停止生成")).toBe(true);
  expect(cancelCount(a)).toBe(0);
  await a.keyboard.press("escape");
  await a.waitUntil(() => cancelCount(a) > 0);
  expect(cancelCount(a)).toBe(1);
});

test("Escape 先关闭底部命令菜单，再停止生成", async () => {
  const a = await running();
  await a.type("消息", "/");
  await a.waitFor("关闭建议");
  await a.keyboard.press("escape");
  expect(a.shows("关闭建议")).toBe(false);
  expect(a.value("消息")).toBe("/");
  expect(a.shows("停止生成")).toBe(true);
  expect(cancelCount(a)).toBe(0);
  await a.keyboard.press("escape");
  await a.waitUntil(() => cancelCount(a) > 0);
  expect(cancelCount(a)).toBe(1);
});

test("Escape 先关闭聊天内查找，再停止生成", async () => {
  const a = await running();
  await a.keyboard.press("mod+f");
  await a.waitFor("查找聊天内容");
  await a.keyboard.press("escape");
  expect(a.shows("查找聊天内容")).toBe(false);
  expect(a.shows("停止生成")).toBe(true);
  expect(cancelCount(a)).toBe(0);
  await a.keyboard.press("escape");
  await a.waitUntil(() => cancelCount(a) > 0);
  expect(cancelCount(a)).toBe(1);
});

test("Escape 先关闭窄屏抽屉，再停止生成", async () => {
  const a = await running({ width: 390, height: 844 });
  expect(a.shows("工作台侧栏")).toBe(false);
  await a.press("打开侧栏");
  await a.waitFor("工作台侧栏");
  await a.keyboard.press("escape");
  expect(a.shows("工作台侧栏")).toBe(false);
  expect(a.shows("停止生成")).toBe(true);
  expect(cancelCount(a)).toBe(0);
  await a.keyboard.press("escape");
  await a.waitUntil(() => cancelCount(a) > 0);
  expect(cancelCount(a)).toBe(1);
});

test("Escape 取消拖动预览且不停止生成", async () => {
  const a = await running();
  expect(box(a, "id:sidebar").width).toBe(280);
  await a.dragAndHold("调整侧栏宽度", { x: 56 });
  expect(box(a, "id:sidebar").width).toBe(336);
  await a.keyboard.press("escape");
  expect(box(a, "id:sidebar").width).toBe(280);
  expect(a.shows("停止生成")).toBe(true);
  expect(cancelCount(a)).toBe(0);
  await a.drop();
  expect(box(a, "id:sidebar").width).toBe(280);
  await a.keyboard.press("escape");
  await a.waitUntil(() => cancelCount(a) > 0);
  expect(cancelCount(a)).toBe(1);
});

test("Escape 先关闭命令菜单，再关闭聊天内查找", async () => {
  const a = await openWeb();
  await a.press("打开 架构审查报告");
  await a.waitFor("依赖检查完毕。");
  await a.keyboard.press("mod+f");
  await a.waitFor("查找聊天内容");
  await a.press("会话命令");
  await a.waitFor("关闭建议");
  expect(a.shows("查找聊天内容")).toBe(true);
  await a.keyboard.press("escape");
  expect(a.shows("关闭建议")).toBe(false);
  expect(a.shows("查找聊天内容")).toBe(true);
  await a.keyboard.press("escape");
  expect(a.shows("查找聊天内容")).toBe(false);
});
