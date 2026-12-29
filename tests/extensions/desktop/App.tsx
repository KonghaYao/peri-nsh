// Linux release test entry. No bundled extension, test key or production workspace.
import { mount, signal, Text, token, View } from "nsh";
import { Extensions } from "nsh/extensions";
import { Window } from "nsh/desktop";
import { installNative, setupExtensions, uninstallNative } from "../../../src/extensions/index";
import { actions, panelFor, type Action } from "../../../src/extensions/registry";
import { Button } from "../../../src/ui/button";

const id = "dev.example.review";
const endpoint = "http://127.0.0.1:" + process.env.PERI_NSH_TEST_PORT;
const busy = signal(true);
const step = signal(0);
const draft = signal("草稿 · ");
const boot = setupExtensions(Extensions);

async function report(event: string, error = "") {
  const response = await fetch(endpoint + "/events", {
    method: "POST",
    body: JSON.stringify({
      event, error, draft: draft(), installed: Extensions.list(),
      actions: actions().map(a => ({ id: a.extensionId, label: a.label })),
    }),
  });
  if (!response.ok) throw Error("Test driver rejected event");
}

async function change() {
  if (busy() || step() >= 3) return;
  busy.set(true);
  try {
    const next = step() + 1;
    if (next === 3) {
      await uninstallNative(id);
    } else {
      const response = await fetch(endpoint + "/v" + next);
      if (!response.ok) throw Error("Missing signed package");
      await installNative(new Uint8Array(await response.arrayBuffer()), id);
    }
    step.set(next);
    await report(next === 3 ? "removed" : "installed");
  } catch (error) {
    await report("error", String(error));
  } finally {
    busy.set(false);
  }
}

function Panel(props: { action: Action }) {
  // Each owns one immutable action identity. Upgrades dispose its old subtree.
  const action = props.action;
  const panel = panelFor(action);
  if (!panel) throw Error("No panel for " + action.id);
  return panel.render({
    appendEnabled: () => !busy() && !!panelFor(action),
    appendPrompt({ text }) {
      if (busy() || !panelFor(action)) return false;
      draft.update(value => value + text);
      void report("prompt");
      return true;
    },
  });
}

function Probe() {
  return (
    <View style={{ flex: 1, backgroundColor: token("background"), alignItems: "center" }}>
      <View style={{ height: 112, justifyContent: "center" }}>
        <Text style={{ color: token("foreground"), fontSize: 20 }}>
          {actions()[0]?.label ?? "尚未启用插件"}
        </Text>
      </View>
      <View style={{ width: 320, height: 96, gap: 8 }}>
        <Each of={actions()}>{action => <Panel action={action()} />}</Each>
      </View>
      <View style={{ height: 48, justifyContent: "center" }}>
        <Text style={{ color: token("foreground") }}>{draft()}</Text>
      </View>
      <Button
        label={["安装第 1 版", "升级到第 2 版", "卸载插件", "已卸载"][step()]}
        variant="outline"
        disabled={busy() || step() === 3}
        onPress={() => void change()}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Peri Extension Probe" frame="none" defaultSize={{ width: 680, height: 340 }}>
    {Probe}
  </Window>
));
void boot.then(() => { busy.set(false); return report("ready"); }, error => report("error", String(error)));
