import { signal } from "nsh";
import type { PeriUiApi } from "../../../src/extensions/api";
import { release } from "./release";

export default function activate(api: PeriUiApi) {
  const Button = api.ui.Button;
  const label = "笔记 v" + release();
  return api.register({
    id: "dev.example.notes",
    api: "1.0",
    actions: [{ id: "open", label, panelId: "checklist", order: 70 }],
    panels: [{
      id: "checklist",
      title: "笔记清单",
      render(ctx) {
        const count = signal(0);
        return (
          <>
            <Button label={`${label} · ${count()}`} onPress={() => count.set(count() + 1)} />
            <Button label="加入草稿" disabled={!ctx.appendEnabled()}
              onPress={() => ctx.appendPrompt({ text: label })} />
          </>
        );
      },
    }],
  });
}
