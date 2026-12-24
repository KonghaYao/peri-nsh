import { Text, View, cleanup, effect, signal, token } from "nsh";
import { gitRepoName, sameGitUrl } from "../../../shared/git-url.mjs";
import { gitStatus } from "../../client/api";
import { cloneState, requestClone, setCloneState } from "../../state/git";
import { epoch } from "../../state/workspace";
import { instance } from "../../state/connection";
import { row } from "../../ui/controls";
import { Button, Icon } from "../../ui/index";

export function GitCloneStatus(props: { projectId: string; url?: string; poll?: boolean }) {
  const state = () => cloneState(props.projectId);
  const matches = (current: ReturnType<typeof state>) =>
    !current || !current.url || !props.url || sameGitUrl(current.url, props.url);
  const retrying = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  effect(() => {
    const current = state();
    if (
      !props.poll ||
      !current ||
      !matches(current) ||
      (current.status !== "queued" && current.status !== "cloning")
    ) {
      return;
    }
    const projectId = props.projectId;
    const requestEpoch = epoch();
    const requestInstance = instance();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const poll = () => {
      if (stopped) return;
      controller = new AbortController();
      void gitStatus([projectId], controller.signal)
        .then((result) => {
          if (stopped || epoch() !== requestEpoch || instance() !== requestInstance) return;
          const next = result?.states?.[projectId];
          if (next) setCloneState(projectId, next, { epoch: requestEpoch, instance: requestInstance });
        })
        .catch(() => {})
        .finally(() => {
          if (stopped) return;
          timer = setTimeout(poll, 1000);
        });
    };
    timer = setTimeout(poll, 500);
    cleanup(() => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      controller?.abort();
    });
  });

  async function retry() {
    const target = props.url || "";
    if (!target || retrying()) return;
    retrying.set(true);
    try {
      await requestClone(props.projectId, target);
    } finally {
      if (alive) retrying.set(false);
    }
  }

  return (
    <If when={state()}>
      {(current) => {
        const mismatch = () => !matches(current());
        const status = () => current().status;
        const targetUrl = () => (mismatch() ? (props.url || "") : (current().url || props.url || ""));
        const repo = () => gitRepoName(targetUrl()) || targetUrl() || "仓库";
        const running = () => !mismatch() && (status() === "queued" || status() === "cloning");
        const failed = () => status() === "failed";
        const needsRetry = () => mismatch() || failed();
        const title = () =>
          mismatch()
            ? "克隆待重试 " + repo()
            : status() === "queued"
              ? "等待克隆 " + repo()
              : status() === "cloning"
                ? "正在克隆 " + repo()
                : status() === "ready"
                  ? "已克隆 " + repo()
                  : "克隆失败 " + repo();
        const detail = () =>
          mismatch()
            ? status() === "queued" || status() === "cloning"
              ? "该项目正在克隆其他仓库，请等待结束后重试。"
              : "本地克隆状态与当前绑定的仓库不一致，请重试克隆当前绑定。"
            : status() === "queued"
              ? "克隆任务已排队，随后开始下载。"
              : status() === "cloning"
                ? "正在从远程仓库拉取到本机。"
                : status() === "ready"
                  ? current().path || "仓库已克隆到本机。"
                  : current().error || "克隆失败，请重试。";
        return (
          <View
            role="status"
            accessibilityState={{ busy: running() }}
            style={{
              ...row,
              gap: 10,
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderRadius: 10,
              backgroundColor: token("muted"),
            }}
          >
            <Icon
              name={needsRetry() ? "circle-help" : running() ? "download" : "check"}
              tone={needsRetry() ? "danger" : "default"}
              size={18}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: 500, color: token("foreground"), numberOfLines: 1 }}>
                {title()}
              </Text>
              <Text
                style={{
                  fontSize: 13,
                  lineHeight: 19,
                  color: needsRetry() ? token("destructive") : token("secondary-foreground"),
                  numberOfLines: 3,
                  userSelect: status() === "ready" && !mismatch() ? "text" : undefined,
                }}
              >
                {detail()}
              </Text>
            </View>
            <If when={needsRetry() && !!props.url}>
              <Button
                label="重试"
                variant="outline"
                disabled={retrying()}
                onPress={() => void retry()}
              />
            </If>
          </View>
        );
      }}
    </If>
  );
}
