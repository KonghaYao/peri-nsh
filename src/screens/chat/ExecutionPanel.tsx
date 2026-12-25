import { Scroll, Text, View, computed, effect, signal, token } from "nsh";
import type { Message } from "../../domain";
import { activeThread, current, epoch } from "../../state/workspace";
import { livePlan, liveTools, status } from "../../state/live";
import { row } from "../../ui/controls";
import { Button, Icon, IconButton } from "../../ui/index";
import { ExecutionSteps } from "./ChatMessage";

// Project the live turn, otherwise the most recent execution in the loaded
// window. Never pin pages or fetch the full transcript just to open the panel.
export function executionPanel(messages: () => Message[]) {
  const open = signal(false);
  const docked = signal(false);
  const live = computed(() => !!current() && activeThread() === current());
  const recent = computed(() => {
    if (live()) return;
    const rows = messages();
    for (let i = rows.length - 1; i >= 0; --i) {
      const m = rows[i];
      if (m.role === "assistant" && (m.tools?.length || m.plan?.length)) return m;
    }
  });
  const tools = () => live() ? liveTools() : recent()?.tools;
  const plan = () => live() ? livePlan() : recent()?.plan;
  const available = () => !!current() && !!(tools()?.length || plan()?.length);
  const visible = () => open() && available();
  function dismiss() {
    if (!visible()) return false;
    open.set(false);
    return true;
  }
  effect(() => {
    current();
    epoch();
    open.set(false);
  });
  effect(() => { if (!available()) open.set(false); });
  return {
    available, live, recent, visible, tools, plan, dismiss, docked,
    layout: (width: number) => docked.set(width >= 904),
    toggle: () => open.update((value) => !value),
  };
}

type Panel = ReturnType<typeof executionPanel>;

export function ExecutionToggle(p: { panel: Panel }) {
  const run = p.panel;
  return (
    <If when={run.available()}>
      <Button icon="terminal" iconSize={17} selected={run.visible()} onPress={run.toggle}
        label={run.docked() ? "执行记录" : undefined}
        accessibilityLabel="执行记录" tooltip={run.visible() ? "收起执行记录" : "展开执行记录"} />
    </If>
  );
}

export function ExecutionPanel(p: { panel: Panel }) {
  const run = p.panel;
  const summary = () => {
    const tools = run.tools() ?? [];
    const failed = tools.filter((tool) => tool.status === "failed" || tool.isError).length;
    return tools.length + " 次调用" + (failed ? " · " + failed + " 次失败" : "");
  };
  return (
    <View testID="execution-panel" style={{
      ...(run.docked() ? { width: 370, borderLeftWidth: 1, paddingHorizontal: 16, backgroundColor: token("muted") }
        : { height: "42%", borderTopWidth: 1 }),
      borderColor: token("border"),
    }}>
      <View style={{ ...row, height: 46, gap: 7 }}>
        <Icon name="terminal" size={17} tone="secondary" />
        <Text role="header" style={{ fontSize: 14, color: token("foreground"), fontWeight: 600, flex: 1 }}>
          {run.live() ? "本轮执行" : "最近执行"}
        </Text>
        <If when={run.tools()?.length}>
          <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{summary()}</Text>
        </If>
        <IconButton icon="x" accessibilityLabel="关闭执行记录" onPress={run.dismiss} iconSize={17} />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, paddingBottom: 14 }}>
        <If when={run.live()}>
          <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>
            {status() || "正在回复"}
          </Text>
        </If>
        <ExecutionSteps live={run.live()} tools={run.tools()} plan={run.plan()} />
      </Scroll>
    </View>
  );
}
