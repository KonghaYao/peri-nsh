import { Text, View, token } from "nsh";
import type { McpInstallPlan, McpMarketItem } from "../../client/api";
import { phone } from "../../state/shell";
import { centered, hover, row } from "../../ui/controls";
import { Button, Icon, type Glyph } from "../../ui/index";
import { marketStatusLabel, type WriteState } from "./mcpData";

export function Tab(p: { label: string; selected: boolean; disabled: boolean; count?: number; on: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.selected }}
      disabled={p.disabled}
      onPress={p.on}
      class={p.disabled ? "" : hover}
      style={{
        ...centered, height: "100%", gap: 7, paddingHorizontal: 8, opacity: p.disabled ? 0.6 : 1,
        borderBottomWidth: 2, borderBottomColor: p.selected ? token("primary") : "transparent",
      }}
    >
      <Text style={{
        fontSize: 15,
        color: p.selected ? token("foreground") : token("secondary-foreground"),
      }}>{p.label}</Text>
      <If when={p.count !== undefined}>
        <View style={{ ...centered, height: 20, minWidth: 20, borderRadius: 6, backgroundColor: token("accent"), paddingHorizontal: 5 }}>
          <Text style={{ fontSize: 12, color: token("secondary-foreground") }}>{p.count}</Text>
        </View>
      </If>
    </View>
  );
}

export function Hint(p: { text: string; warning?: boolean }) {
  return (
    <Text style={{
      fontSize: 13, lineHeight: 20, userSelect: "text",
      color: p.warning ? token("warning") : token("secondary-foreground"),
    }}>{p.text}</Text>
  );
}

export function Feedback(p: { text: string; retry?: () => void; label?: string }) {
  return (
    <View accessibilityLiveRegion="polite" style={{ ...row, gap: 8, paddingVertical: 8 }}>
      <Text style={{ flex: 1, fontSize: 13, lineHeight: 20, color: token("destructive"), userSelect: "text" }}>{p.text}</Text>
      <If when={p.retry}>
        <Button accessibilityLabel={p.label} label="重试" variant="outline" icon="refresh-cw" iconSize={14}
          height={phone() ? 44 : 36} onPress={() => p.retry?.()} />
      </If>
    </View>
  );
}

export function Receipt(p: { state: WriteState }) {
  const error = () => p.state.kind === "unknown" || p.state.kind === "error";
  return (
    <View accessibilityLiveRegion="polite" style={{
      ...row, gap: 9, marginTop: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
      backgroundColor: p.state.kind === "saved" ? token("success-muted") : token("muted"),
    }}>
      <Icon name={error() ? "circle-help" : p.state.kind === "pending" ? "clock-3" : "circle-check"}
        tone={error() ? "danger" : "default"} size={17} />
      <View style={{ flexDirection: phone() ? "column" : "row", flex: 1, gap: phone() ? 2 : 8 }}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: error() ? token("destructive") : token("foreground") }}>
          {p.state.title}
        </Text>
        <Text style={{ fontSize: 13, lineHeight: 20, flexShrink: 1, color: token("secondary-foreground"), userSelect: "text" }}>
          {p.state.detail}
        </Text>
      </View>
    </View>
  );
}

export function EmptyPlugins(p: { title: string; detail: string; icon: Glyph; action?: string; onPress?: () => void }) {
  return (
    <View style={{ alignItems: "center", gap: 10, paddingVertical: phone() ? 72 : 124, paddingHorizontal: 16 }}>
      <View style={{ ...centered, width: 60, height: 60, borderRadius: 19, backgroundColor: token("muted"), marginBottom: 5 }}>
        <Icon name={p.icon} size={25} tone="secondary" />
      </View>
      <Text style={{ color: token("foreground"), fontSize: 20 }}>{p.title}</Text>
      <Text style={{ color: token("secondary-foreground"), fontSize: 14, lineHeight: 21, textAlign: "center" }}>{p.detail}</Text>
      <If when={p.action && p.onPress}>
        <Button variant="primary" icon="search" iconSize={16} label={p.action} onPress={() => p.onPress?.()}
          height={44} paddingX={18} style={{ marginTop: 9 }} />
      </If>
    </View>
  );
}

export function Badge(p: { label: string; active?: boolean }) {
  return (
    <View style={{
      ...centered, gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7,
      backgroundColor: p.active ? token("success-muted") : token("muted"),
    }}>
      <If when={p.active}><Icon name="check" size={12} /></If>
      <Text style={{ fontSize: 12, color: p.active ? token("foreground") : token("secondary-foreground") }}>{p.label}</Text>
    </View>
  );
}

export function MarketItem(p: { item: McpMarketItem; width?: number; installed: string; open: () => void }) {
  const name = () => p.item.title || p.item.name;
  const letter = () => Array.from((p.item.title || p.item.name.split("/").at(-1) || p.item.name).trim())[0]?.toUpperCase();
  return (
    <View
      role="button" accessibilityLabel={name()} onPress={p.open} class={hover}
      style={{
        ...row, gap: phone() ? 10 : 14, width: p.width ?? "100%", minHeight: p.width ? 134 : 96,
        padding: phone() ? 13 : 18, borderWidth: 1, borderRadius: 14, borderColor: token("border"),
      }}
    >
      <View style={{
        ...centered, alignSelf: "flex-start", width: 38, height: 38,
        backgroundColor: token("muted"), borderRadius: 11,
      }}>
        <Text style={{ fontSize: 18, color: token("secondary-foreground") }}>{letter()}</Text>
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ flexShrink: 1, fontSize: 16, lineHeight: 22, numberOfLines: 1, color: token("foreground") }}>
            {name()}
          </Text>
          <Text style={{ fontSize: 12, maxWidth: "30%", numberOfLines: 1, color: token("muted-foreground") }}>{"v" + p.item.version}</Text>
        </View>
        <If when={p.item.title && p.item.title !== p.item.name}>
          <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>{p.item.name}</Text>
        </If>
        <If when={p.item.description}>
          <Text style={{ fontSize: 14, lineHeight: 21, color: token("secondary-foreground"), numberOfLines: 2 }}>
            {p.item.description}
          </Text>
        </If>
        <If when={p.item.status !== "active"}><Hint text={marketStatusLabel(p.item.status)} warning /></If>
        <If when={p.installed}><Hint text={p.installed} /></If>
      </View>
      <Icon name="chevron-right" tone="muted" size={16} />
    </View>
  );
}

export function Info(p: { label: string; value?: string }) {
  return (
    <If when={p.value}>
      <View style={{ ...row, gap: 10, alignItems: "flex-start" }}>
        <Text style={{ width: 64, fontSize: 13, lineHeight: 20, color: token("muted-foreground") }}>{p.label}</Text>
        <Text style={{ flex: 1, fontSize: 13, lineHeight: 20, color: token("foreground"), userSelect: "text" }}>{p.value}</Text>
      </View>
    </If>
  );
}

export function Plan(p: { plan: McpInstallPlan; warnings?: string[] }) {
  const warnings = () => Array.from(new Set([...(p.plan.warnings ?? []), ...(p.warnings ?? [])]));
  return (
    <View style={{ gap: 9 }}>
      <View style={{ padding: 14, borderRadius: 12, backgroundColor: token("muted"), gap: 6 }}>
        <View style={{ ...row, gap: 8, marginBottom: 3 }}>
          <Icon name={p.plan.kind === "npm" ? "terminal" : "globe"} size={16} />
          <Text style={{ fontSize: 14, color: token("foreground") }}>安装计划</Text>
        </View>
        <Info label="运行方式" value={(p.plan.kind === "npm" ? "本地 npm" : "远程 HTTPS") + " · " + p.plan.transport} />
        <Info label={p.plan.kind === "npm" ? "启动命令" : "服务地址"} value={p.plan.targetDisplay} />
        <If when={p.plan.identifier && p.plan.identifier !== p.plan.targetDisplay}>
          <Info label="插件标识" value={p.plan.identifier} />
        </If>
        <Info label="软件源" value={[p.plan.registryType, p.plan.registryBaseUrl].filter(Boolean).join(" · ")} />
        <Info label="包版本" value={p.plan.version} />
        <Info label="运行工具" value={p.plan.runtimeHint} />
      </View>
      <Each of={warnings()} key={(w) => w}>
        {(w) => <Hint text={w()} warning />}
      </Each>
      <Hint warning={p.plan.kind === "npm"} text={p.plan.kind === "npm"
        ? "安装时不运行 npm。连接时以当前用户身份运行第三方代码，后续调用可能无需逐次确认。"
        : "安装仅保存配置。调用工具时，请求内容会发送到上方的第三方服务。"} />
      <Hint text="安装不会写入密钥、请求头或环境变量。" />
    </View>
  );
}

export function Confirm(p: {
  action: "更新" | "安装" | "卸载"; pending: boolean; disabled: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <Hint text="仅写入 Peri 全局配置，已有会话保持原配置，不会自动重启。离开页面不会撤销已提交的操作。" />
      <View style={{ ...row, gap: 9, justifyContent: "flex-end" }}>
        <Button variant="outline" label={"取消" + p.action} disabled={p.pending} height={44} paddingX={14} onPress={p.onCancel} />
        <Button variant={p.action === "卸载" ? "danger" : "primary"} label={p.pending ? "提交中" : "确认" + p.action}
          disabled={p.pending || p.disabled} height={44} paddingX={15} onPress={p.onConfirm} />
      </View>
    </View>
  );
}
