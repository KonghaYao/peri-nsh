import { signal } from "nsh";
import type { PeriUiApi } from "../../src/extensions/api";

export default function activate(api: PeriUiApi) {
  const Button = api.ui.Button;
  return api.register({
    id: "dev.example.review",
    api: "1.0",
    actions: [{ id: "open", label: "审阅清单", panelId: "checklist", order: 60 }],
    panels: [{
      id: "checklist",
      title: "审阅清单",
      render(ctx) {
        const count = signal(0);
        return (
          <>
            <Button label={`已检查 ${count()} 项`} onPress={() => count.set(count() + 1)} />
            <Button label="加入审阅提示" disabled={!ctx.appendEnabled()}
              onPress={() => ctx.appendPrompt({ text: "请审阅本次修改并检查遗漏的测试。" })} />
          </>
        );
      },
    }],
  });
}
