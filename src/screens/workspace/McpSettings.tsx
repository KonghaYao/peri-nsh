import { cleanup, signal, Text, token, View } from "nsh";
import { ApiError, mcpConfigure, mcpSettings, type McpGlobalServer, type McpSettingsData } from "../../client/api";
import { instance, miniMode } from "../../state/connection";
import { row } from "../../ui/controls";
import { Button, ListItem, Separator } from "../../ui/index";
import { Explain, Section } from "../../ui/form";
import { MCP_TAG_MAX } from "../../../shared/mcp-limits.mjs";

export function McpSettings(p: {
  server: McpGlobalServer; writable: boolean; onClose: () => void; onSaved: () => void;
  onSaving: (value: boolean) => void;
}) {
  const name = p.server.name;
  const host = instance();
  const controller = new AbortController();
  const current = () => !controller.signal.aborted && instance() === host;
  cleanup(() => controller.abort());
  const original = signal<McpSettingsData | undefined>(undefined);
  const disabled = signal(false);
  const direct = signal(false);
  const pending = signal(false);
  const error = signal("");
  const changed = () => original()?.disabled !== disabled() || original()?.direct !== direct();
  const locked = () => pending() || !p.writable || !!error();
  function valid(data: McpSettingsData) {
    return data?.name === name && typeof data.disabled === "boolean" && typeof data.direct === "boolean" &&
      typeof data.configTag === "string" && !!data.configTag && data.configTag.length <= MCP_TAG_MAX;
  }

  function failure(e: unknown, fallback: string) {
    if (e instanceof ApiError) {
      if (e.code === "mcp_config_conflict") return "插件配置已变化，请重新读取后再修改。";
      if (e.code === "mcp_custom_policy") return "启动方式或策略已自定义，请在 Peri 设置中修改。";
      if (e.code === "mcp_config_read_only") return "当前配置只读。";
      if (e.code === "mcp_server_not_found") return "插件已移除，请返回并刷新列表。";
    }
    return fallback;
  }

  async function load() {
    if (pending() || !current()) return;
    pending.set(true);
    original.set(undefined);
    error.set("");
    try {
      const data = await mcpSettings(name, controller.signal);
      if (!current()) return;
      if (!valid(data)) throw Error();
      original.set(data);
      disabled.set(data.disabled);
      direct.set(data.direct);
    } catch (e) {
      if (current()) error.set(failure(e, "无法读取插件配置，请重新读取。"));
    } finally {
      if (current()) pending.set(false);
    }
  }

  async function save() {
    const data = original();
    if (!current() || !data || locked() || !changed()) return;
    pending.set(true);
    p.onSaving(true);
    try {
      const out = await mcpConfigure({ ...data, disabled: disabled(), direct: direct() });
      if (!current()) return;
      if (!valid(out) || out.direct !== direct() || out.disabled !== disabled()) throw Error();
      p.onSaved();
    } catch (e) {
      if (current()) error.set(failure(e, "保存结果未确认，请重新读取后核对。"));
    } finally {
      p.onSaving(false);
      if (current()) pending.set(false);
    }
  }

  void load();
  return (
    <View style={{ gap: 6, paddingHorizontal: 4 }}>
      <View style={{ gap: 4, paddingHorizontal: 12, paddingVertical: 8 }}>
        <Text style={{ fontSize: 19, lineHeight: 26, color: token("foreground"), userSelect: "text" }}>{name}</Text>
        <Text style={{ fontSize: 13, color: token("secondary-foreground"), userSelect: "text" }}>
          {p.server.transport + (p.server.registry ? " · " + p.server.registry.version : "")}
        </Text>
      </View>
      <Separator />
      <If when={!original() && pending()}><Explain>正在读取插件配置…</Explain></If>
      <If when={original()}>
        <View style={{ ...row, paddingHorizontal: 12, paddingVertical: 8, gap: 10 }}>
          <Text style={{ flex: 1, fontSize: 15, color: token("foreground") }}>{disabled() ? "已停用" : "已启用"}</Text>
          <Button label={disabled() ? "启用插件" : "停用插件"} variant="outline" disabled={locked()}
            onPress={() => disabled.set(!disabled())} />
        </View>
        <If when={!disabled()}>
          <Section title="新聊天中的工具" />
          <ListItem icon="search" label="按需查找" detail="先搜索工具，再调用。适合工具较多的插件。"
            selected={!direct()} disabled={locked()} onPress={() => direct.set(false)} />
          <ListItem icon="layers" label="直接提供给模型" detail="每轮都提供该插件的全部工具，会占用更多上下文。"
            selected={direct()} disabled={locked()} onPress={() => direct.set(true)} />
        </If>
        <Explain>{miniMode() === "managed"
          ? "保存后请新建聊天。首次连接可能需要稍等，已有聊天仍可能使用原配置。"
          : "只修改本机 Peri 配置。外接 Mini 需在对应主机上另行配置。"}</Explain>
        <If when={!p.writable}><Explain>当前配置只读。</Explain></If>
      </If>
      <If when={error()}>
        <Text style={{ fontSize: 14, lineHeight: 21, marginHorizontal: 12, color: token("destructive") }}>{error()}</Text>
      </If>
      <View style={{ ...row, gap: 10, justifyContent: "flex-end", padding: 8 }}>
        <Button label="取消" disabled={pending()} onPress={p.onClose} />
        <If when={error()} else={
          <If when={original() && p.writable}>
            <Button label={pending() ? "保存中…" : "保存配置"} onPress={() => void save()}
              variant="primary" disabled={locked() || !changed()} />
          </If>
        }>
          <Button label="重新读取" onPress={() => void load()} disabled={pending()} variant="outline" />
        </If>
      </View>
    </View>
  );
}
