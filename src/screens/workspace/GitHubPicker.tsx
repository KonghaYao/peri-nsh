import { Text, View, resource, signal, token } from "nsh";
import { gitUrlProblem, normalizeGitUrl, sameGitUrl } from "../../../shared/git-url.mjs";
import { gitGithub, type GitHubReason, type GitRepo } from "../../client/api";
import { editProjectDraft, projectDraft, returnToProjectForm } from "../../state/projectDraft";
import { row } from "../../ui/controls";
import { Explain } from "../../ui/form";
import { Button, Empty, Field, ListItem } from "../../ui/index";

function unavailableText(reason: GitHubReason, fallback: string) {
  switch (reason) {
    case "gh_missing":
      return "未检测到 GitHub CLI（gh）。返回项目表单后仍可手动填写 Git 仓库地址。";
    case "gh_not_logged_in":
      return "GitHub CLI 尚未登录。请在终端运行 gh auth login 后重试，或返回项目表单手动填写地址。";
    case "gh_timeout":
      return "读取 GitHub 仓库列表超时，请重试或返回手动填写地址。";
    case "gh_bad_response":
      return "GitHub 返回了无法识别的仓库列表，请重试或返回手动填写地址。";
    case "gh_output_limit":
      return "GitHub 仓库列表响应过大，请重试或返回手动填写地址。";
    default:
      return fallback || "无法读取 GitHub 仓库列表，请检查网络和 gh 登录状态后重试，或返回手动填写地址。";
  }
}

function transportErrorText(error: unknown) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "读取 GitHub 仓库列表超时，请重试。";
  }
  return "无法读取 GitHub 仓库列表，请检查本机服务后重试。";
}

export function GitHubPicker() {
  const result = resource(async ({ signal }) => gitGithub(signal));
  const query = signal("");
  const loading = () => {
    const state = result.state();
    return state === "unresolved" || state === "pending" || state === "refreshing";
  };
  const loaded = () => (result.state() === "ready" ? result() : undefined);
  const currentUrl = () => {
    const value = projectDraft().gitUrl.trim();
    return value && !gitUrlProblem(value) ? normalizeGitUrl(value) ?? "" : "";
  };
  const unavailable = () => {
    const value = loaded();
    return value && value.status === "unavailable" ? value : undefined;
  };
  const repos = () => {
    const value = loaded();
    return value && value.status === "ready" && Array.isArray(value.repos) ? value.repos : [];
  };
  const filtered = () => {
    const value = query().trim().toLowerCase();
    if (!value) return repos();
    return repos().filter(
      (repo) =>
        repo.nameWithOwner.toLowerCase().includes(value) || repo.description.toLowerCase().includes(value),
    );
  };
  const choose = (repo: GitRepo) => {
    editProjectDraft({ gitUrl: repo.url });
    returnToProjectForm();
  };
  const retry = () => result.refetch();
  return (
    <View>
      <View style={{ ...row, paddingHorizontal: 8, paddingBottom: 6, gap: 8 }}>
        <Button label="返回项目表单" icon="chevron-left" variant="ghost" onPress={returnToProjectForm} />
      </View>
      <If when={loading()}>
        <View style={{ gap: 8, paddingHorizontal: 12, paddingVertical: 12 }}>
          <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>
            正在读取 GitHub 仓库…
          </Text>
        </View>
      </If>
      <If when={!loading() && result.state() === "errored"}>
        <Empty
          icon="circle-help"
          title="无法读取 GitHub 仓库"
          detail={transportErrorText(result.error())}
          label="重试"
          onPress={retry}
        />
      </If>
      <If when={!loading() && !!unavailable()}>
        <Empty
          icon="git-branch"
          title="无法列出 GitHub 仓库"
          detail={unavailableText(unavailable()!.reason, unavailable()!.message)}
          label="重试"
          onPress={retry}
        />
      </If>
      <If when={!loading() && !unavailable() && loaded()?.status === "ready"}>
        <View>
          <If when={repos().length > 0}>
            <Field
              label="搜索仓库"
              placeholder="按仓库名或描述筛选"
              value={query()}
              onChange={query.set}
            />
          </If>
          <If
            when={repos().length === 0}
            else={
              <If
                when={filtered().length === 0}
                else={
                  <Each of={filtered()} key={(repo) => repo.nameWithOwner}>
                    {(repo) => (
                      <ListItem
                        label={repo().nameWithOwner}
                        detail={repo().isPrivate ? "私有" : undefined}
                        icon="git-branch"
                        selected={sameGitUrl(repo().url, currentUrl())}
                        onPress={() => choose(repo())}
                      />
                    )}
                  </Each>
                }
              >
                <Empty
                  icon="search"
                  title="没有匹配的仓库"
                  detail="换个关键词，或清除搜索后查看全部仓库。"
                  label="清除搜索"
                  onPress={() => query.set("")}
                />
              </If>
            }
          >
            <Empty
              icon="git-branch"
              title="没有可选的 GitHub 仓库"
              detail="当前账号下没有仓库，或组织尚未授权。返回项目表单后可手动填写仓库地址。"
              label="刷新列表"
              onPress={retry}
            />
          </If>
          <Explain>列表来自本机 GitHub CLI，按 GitHub 返回顺序最多显示 50 个仓库。</Explain>
        </View>
      </If>
      <If
        when={
          !loading() &&
          result.state() !== "errored" &&
          !unavailable() &&
          loaded()?.status !== "ready"
        }
      >
        <Empty
          icon="circle-help"
          title="无法读取 GitHub 仓库"
          detail="服务返回了无法识别的仓库列表，请重试或返回手动填写地址。"
          label="重试"
          onPress={retry}
        />
      </If>
    </View>
  );
}
