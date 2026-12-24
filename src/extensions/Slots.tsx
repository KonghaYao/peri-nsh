import { cleanup, createMotion, effect, ErrorBoundary, signal, Text, untracked, View, windowSize } from "nsh";
import { ask } from "../chat/turn";
import { draft, draftKey, edit } from "../state/drafts";
import { close, panel, show, tell, visit } from "../state/shell";
import { busy, current, data, dotActive, epoch, group, project, ready } from "../state/workspace";
import { snapshot } from "../storage/snapshot";
import { Button, ListItem } from "../ui/index";
import { fitsInput } from "../../shared/input-size.mjs";
import { actions, panelFor, type Action } from "./registry";
import type { PanelContext } from "./api";

const selected = signal<Action | undefined>(undefined);
const panelEnter = { enter: "fadeInUp", duration: 150 } as const;

export const panelMotion = () => createMotion(panelEnter).style;

function openAction(action: Action) {
  if (!ready() || ask() || !panelFor(action)) return;
  selected.set(action);
  show("extension");
}

export function extensionTitle() {
  const action = selected();
  return (action && panelFor(action)?.title) || "插件面板";
}

/** One wide-screen shortcut. The complete list also works without a chat. */
export function ExtensionShortcut() {
  return (
    <If when={windowSize().width >= 1100 ? actions()[0] : undefined}>
      {(action) => (
        <Button label={action().label} tooltip={action().label} size="sm"
          style={{ maxWidth: 144 }} onPress={() => openAction(action())} />
      )}
    </If>
  );
}

export function ExtensionActions(p: { extensionId?: string }) {
  return (
    <Each of={actions().filter((a) => !p.extensionId || a.extensionId === p.extensionId)}
      key={(a) => a.extensionId + "/" + a.id}>
      {(action) => <ListItem icon="layers" label={action().label} onPress={() => openAction(action())} />}
    </Each>
  );
}

function Content(p: { action: Action }) {
  // Snapshot the opening destination, not the draft. A retained callback
  // must not edit a new destination or a later visit to the same panel.
  const action = p.action;
  const content = panelFor(action);
  const generation = epoch(), opened = visit(), session = current(), projectId = group(), key = draftKey();
  let mounted = true;
  cleanup(() => { mounted = false; });
  const enabled = () => mounted && panel() === "extension" && visit() === opened &&
    epoch() === generation && current() === session && group() === projectId && draftKey() === key &&
    selected() === action && !!panelFor(action) && ready() && !!project() && !dotActive() &&
    !busy() && !ask() && !draft().unconfirmed;
  const context: PanelContext = {
    appendEnabled: enabled,
    appendPrompt(input) {
      const prompt = input?.text;
      if (!enabled() || typeof prompt !== "string" || !prompt.trim()) return false;
      const text = [draft().text, prompt].filter(Boolean).join("\n");
      if (!fitsInput(text)) {
        tell("追加后草稿超过 1 MiB，请先精简");
        return false;
      }
      try {
        snapshot({ ...data(), drafts: { ...data().drafts, [key]: { ...draft(), text } } });
      } catch {
        tell("工作区无法保存这份草稿，请先清理本地数据");
        return false;
      }
      edit({ text });
      close();
      return true;
    },
  };
  return content?.render(context);
}

export function ExtensionPanel() {
  const action = selected();
  const style = panelMotion();
  cleanup(() => {
    if (selected() === action) selected.set(undefined);
  });
  effect(() => {
    if ((!action || !panelFor(action)) && panel() === "extension") untracked(close);
  });
  if (!action) return null;
  return (
    <View class="gap-2 px-3" style={style}>
      <Text class="text-xs text-muted-foreground">{action.extensionId}</Text>
      <ErrorBoundary fallback={(_error, reset) => (
        <View class="gap-2">
          <Text class="text-sm text-destructive">插件面板出现错误。可重试或关闭面板。</Text>
          <Button label="重试打开面板" onPress={reset} />
        </View>
      )}>
        <Content action={action} />
      </ErrorBoundary>
    </View>
  );
}
