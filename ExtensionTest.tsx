import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { Workbench } from "./src/screens/shell/Workbench";
import review from "./examples/review/Review";
import type { PanelContext, PeriUiApi } from "./src/extensions/api";

let previous: PanelContext | undefined;

// Replace only the browser's ESM importer. Exercise the real registry,
// dialogs, pairing, draft and HTTP client in the headless shell.
Object.defineProperty(globalThis, "periImportExtension", {
  value: async ({ build }: { build: number }) => {
    if (build === 1) return review;
    return (api: PeriUiApi) => {
      const Button = api.ui.Button;
      const release = api.register({
        id: "dev.example.review",
        api: "1.0",
        actions: [{ id: "open", label: "审阅 " + build, panelId: "list" }],
        replacement: { target: "core.review", label: "核对变更", prompt: "检查全部变更。" },
        panels: [{
          id: "list",
          title: "检查",
          render(ctx) {
            if (build === 4) throw Error("render");
            const old = previous;
            previous = ctx;
            return (
              <>
                <Button label="过期操作" onPress={() => old?.appendPrompt({ text: "过期" })} />
                <Button label="追加提示" onPress={() => ctx.appendPrompt({ text: "新提示" })} />
              </>
            );
          },
        }],
      });
      if (build === 3) throw Error("activate");
      return release;
    };
  },
});

mount(() => (
  <Window id="main" title="Peri" defaultSize={{ width: 1365, height: 900 }}>
    {Workbench}
  </Window>
));
