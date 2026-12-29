import { DisclosureArrow, expandLayout, Reveal } from "../../ui/motion";
import { Scroll, Text, View, type ViewRef, effect, signal, token } from "nsh";
import type { ToolEntry, ToolTodo } from "../../domain";
import { copy } from "../../client/system";
import { fail } from "../../state/shell";
import { hover, row } from "../../ui/controls";
import { Icon, IconButton, type Glyph } from "../../ui/index";

const statusText = (status: ToolEntry["status"]) =>
  status === "completed"
    ? "完成"
    : status === "failed"
      ? "失败"
      : status === "cancelled"
        ? "已取消"
        : status === "pending"
          ? "等待"
          : "运行中";

const mono = "Menlo, ui-monospace, monospace";
const originalName = (name: string) => name.replace(/^mcp__(workspace|peri)__/, "");

function pluginCall(name: string) {
  const match = /^mcp__(.+?)__(.+)$/.exec(originalName(name));
  return match ? { server: match[1], method: match[2] } : undefined;
}

function action(name: string) {
  switch (originalName(name)) {
    case "ToolSearch": return "查找工具";
    case "ToolInvoke": return "调用工具";
    case "AskUserQuestion": return "询问你的选择";
    case "Bash": return "运行命令";
    case "TodoWrite": return "更新待办";
    case "Task":
    case "Agent": return "执行子任务";
    case "WebFetch": return "读取网页";
    case "WebSearch": return "搜索网页";
    case "Glob": return "查找文件";
    case "Grep": return "搜索内容";
    case "Read": return "读取文件";
    case "Write": return "写入文件";
    case "Edit": return "编辑文件";
    case "folder_operations": return "操作目录";
    default: return displayName(name);
  }
}

function symbol(name: string): Glyph {
  switch (originalName(name)) {
    case "ToolSearch": return "search";
    case "Bash": return "terminal";
    case "TodoWrite": return "list-checks";
    case "Task":
    case "Agent": return "git-branch";
    case "WebFetch":
    case "WebSearch": return "globe";
    case "Glob":
    case "Grep": return "search";
    case "Read": return "file-text";
    case "Write":
    case "Edit": return "file-code";
    default: return "layers";
  }
}

function displayName(name: string) {
  const original = originalName(name);
  if (original === "Bash") return "Shell";
  if (original === "folder_operations") return "Folder";
  return original;
}

function short(value: string, limit: number) {
  const chars = Array.from(value);
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : value;
}

function summarize(tool: ToolEntry) {
  const name = originalName(tool.name);
  const input = tool.rawInput;
  if (name === "TodoWrite") {
    const count = tool.todos?.length ?? 0;
    return count ? count + " 项待办" : "";
  }
  if (!input || typeof input !== "object") return typeof input === "string" ? short(input, 120) : "";
  const row = input as Record<string, unknown>;
  const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : "");
  if (name === "Bash") return short(text("command"), 400);
  if (name === "Read" || name === "Write" || name === "Edit") return text("file_path") || text("path");
  if (name === "Glob" || name === "Grep") {
    const pattern = text("pattern") || text("query");
    return pattern ? 'pattern: "' + short(pattern, 200) + '"' : "";
  }
  if (name === "folder_operations") return (text("operation") + " " + text("folder_path")).trim();
  if (name === "WebSearch") {
    const query = text("query");
    return query ? 'query: "' + short(query, 60) + '"' : "";
  }
  if (name === "WebFetch") return text("url");
  if (name === "ToolSearch") {
    const query = text("query").replace(/^select:/, "");
    const plugin = pluginCall(query);
    return plugin ? plugin.server + " · " + plugin.method : query;
  }
  if (name === "ToolInvoke" || name === "ExecuteExtraTool") return text("name") || text("tool_name");
  if (name === "Task" || name === "Agent") return text("description") || text("prompt");
  const first = Object.values(row).find((value) => typeof value === "string");
  return typeof first === "string" ? short(first, 120) : "";
}

export function PlanRows(p: { items: ToolTodo[] }) {
  return (
    <View style={{ gap: 7 }}>
      <Each of={p.items}>
        {(item) => (
          <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
            <View style={{ paddingTop: 2 }}>
              <Icon
                name={item().status === "completed" ? "circle-check" : item().status === "in_progress" ? "circle-dot" : "clock-3"}
                tone={item().status === "pending" ? "muted" : "primary"}
                size={15}
              />
            </View>
            <Text style={{
              color: item().status === "completed" ? token("muted-foreground") : token("foreground"),
              fontSize: 13.5, lineHeight: 20, flex: 1, userSelect: "text",
            }}>
              {item().content}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}

function Detail(p: { title: string; value: string; failed?: boolean }) {
  return (
    <View style={{ backgroundColor: token("muted"), borderRadius: 8, paddingHorizontal: 10, paddingBottom: 8 }}>
      <View style={{ ...row, height: 32 }}>
        <Text style={{ color: token("secondary-foreground"), fontSize: 12, flex: 1 }}>{p.title}</Text>
        <IconButton accessibilityLabel={"复制" + p.title} icon="copy" size={26} iconSize={14}
          tone="secondary" onPress={() => void copy(p.value).catch(fail)} />
      </View>
      <Scroll style={{ maxHeight: 240 }}>
        <Text style={{
          userSelect: "text", color: p.failed ? token("destructive") : token("foreground"),
          fontFamily: mono, fontSize: 13, lineHeight: 20,
        }}>{p.value}</Text>
      </Scroll>
    </View>
  );
}

// The input describes a requested substitution. It cannot establish that the
// file changed, a line number in the file or any content outside those strings.
function substitution(tool: ToolEntry) {
  if (originalName(tool.name) !== "Edit" || tool.inputTruncated) return;
  const input = tool.rawInput;
  if (!input || typeof input !== "object") return;
  const { old_string, new_string } = input as Record<string, unknown>;
  if (typeof old_string !== "string" || typeof new_string !== "string" || old_string === new_string) return;
  return { before: old_string, after: new_string };
}

function markedLines(text: string, marker: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
    lines[lines.length - 1] += " ↵";
  }
  return lines.map((value) => marker + " " + value).join("\n");
}

function Replacement(p: { before: string; after: string }) {
  const style = { fontFamily: mono, fontSize: 13, lineHeight: 20, paddingVertical: 6, paddingHorizontal: 9 };
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ fontSize: 12, color: token("muted-foreground") }}>替换请求预览</Text>
      <Scroll style={{ maxHeight: 260, borderRadius: 8 }}>
        <If when={p.before}>
          <Text style={{ ...style, color: token("destructive"), backgroundColor: token("destructive-muted"), userSelect: "text" }}>
            {markedLines(p.before, "−")}
          </Text>
        </If>
        <If when={p.after}>
          <Text style={{ ...style, color: token("primary"), backgroundColor: token("success-muted"), userSelect: "text" }}>
            {markedLines(p.after, "+")}
          </Text>
        </If>
      </Scroll>
    </View>
  );
}

// The final reply reuses the live ToolEntry objects in a new virtual row.
// Hand off expansion once by object identity. Call IDs may repeat across turns.
const expandedLive = new WeakSet<ToolEntry>();

export function ToolCard(p: { tool: () => ToolEntry; live?: boolean; planVisible?: boolean }) {
  const tool = p.tool;
  let inherited = !p.live && expandedLive.delete(tool());
  const open = signal(inherited);
  if (p.live) {
    effect(() => {
      if (open()) expandedLive.add(tool());
      else expandedLive.delete(tool());
    });
  }
  let card: ViewRef | undefined;
  function toggle() {
    inherited = false;
    expandLayout(card);
    open.update((v) => !v);
  }
  const plugin = () => pluginCall(tool().name);
  const failed = () => !!tool().isError || tool().status === "failed";
  const state = () => statusText(failed() ? "failed" : tool().status);
  const input = () => {
    const value = tool().rawInput;
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  };
  return (
    <View ref={(r) => { card = r; }} testID="tool-card" style={{
      gap: 7, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 11, borderWidth: 1,
      backgroundColor: failed() ? token("destructive-surface") : token("muted"), borderColor: failed() ? token("destructive-border") : token("border"),
    }}>
      <View role="button" accessibilityLabel={plugin()
        ? "插件 " + plugin()!.server + " · " + plugin()!.method + " · " + state()
        : "工具 " + displayName(tool().name) + " · " + state()}
        class={hover} accessibilityState={{ expanded: open() }} onPress={toggle}
        style={{ ...row, gap: 8, borderRadius: 6, minHeight: 26 }}>
        <Icon name={plugin() ? "plug" : symbol(tool().name)} tone={failed() ? "danger" : "secondary"} size={16} />
        <Text style={{ color: token("foreground"), fontSize: 13, numberOfLines: 1, maxWidth: "38%" }}>
          {plugin()?.server ?? action(tool().name)}
        </Text>
        <Text style={{ fontSize: 12.5, color: token("secondary-foreground"), flex: 1, numberOfLines: 1, fontFamily: mono }}>
          {plugin()?.method ?? summarize(tool())}
        </Text>
        <If when={tool().status === "completed" && !failed()}
          else={<Text style={{ color: failed() ? token("destructive") : token("muted-foreground"), fontSize: 12 }}>{state()}</Text>}>
          <Icon name="check" tone="primary" size={15} />
        </If>
        <DisclosureArrow open={open()} size={15} />
      </View>
      <If when={tool().todos?.length && (!p.planVisible || open())}>
        <PlanRows items={tool().todos ?? []} />
      </If>
      <If when={open()} else={
        <If when={failed() && tool().output}>
          <Text style={{
            color: token("destructive"), fontFamily: mono, fontSize: 12.5, lineHeight: 19,
            userSelect: "text", numberOfLines: 3, paddingBottom: 3,
          }}>{tool().output}</Text>
        </If>
      }>
        <Reveal gap={7} immediate={inherited}>
          <Each of={tool().locations ?? []}>
            {(loc) => (
              <Text style={{ color: token("secondary-foreground"), fontSize: 12, userSelect: "text", fontFamily: mono }}>
                {loc().path}
              </Text>
            )}
          </Each>
          <If when={substitution(tool())}>
            {(change) => <Replacement before={change().before} after={change().after} />}
          </If>
          <If when={plugin() && tool().output}>
            <Detail title={failed() ? "插件错误" : "插件结果"} value={tool().output ?? ""} failed={failed()} />
          </If>
          <If when={tool().rawInput != null}><Detail title="调用参数" value={input()} /></If>
          <If when={!plugin() && tool().output}><Detail title="执行输出" value={tool().output ?? ""} failed={failed()} /></If>
          <Text style={{ fontSize: 12, color: token("muted-foreground"), userSelect: "text" }}>
            {tool().name + "  ·  调用 ID  " + tool().id}
          </Text>
        </Reveal>
      </If>
      <If when={open() && (tool().inputTruncated || tool().outputTruncated)}>
        <Text style={{ fontSize: 12, color: token("muted-foreground") }}>
          {[tool().inputTruncated ? "参数" : "", tool().outputTruncated ? "输出" : ""].filter(Boolean).join("、") + "已截断"}
        </Text>
      </If>
    </View>
  );
}
