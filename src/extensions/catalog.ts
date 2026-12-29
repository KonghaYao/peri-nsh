import { batch, computed, effect, signal, untracked } from "nsh";
import { ask } from "../chat/turn";
import { api, ApiError, web } from "../client/http";
import { instance, pairing } from "../state/connection";
import { panel, tell } from "../state/shell";
import { engagedSessions } from "../state/dispatch";
import { busy, epoch, ready } from "../state/workspace";
import {
  compatible, confirm, deploy, githubOffer, resolve,
  type Candidate, type Offer, type Policy, type Remote, type Subscription,
} from "./github";
import { ActivationError, nativeLoader, uninstallNative } from "./index";
import { registered } from "./registry";
import { removeWeb, restoreWeb, webImporter, type PackageRef } from "./web";

type Catalog = {
  enabled: boolean; rejected?: number; items: Candidate[]; installed: PackageRef[];
  github?: boolean; checkIntervalMs?: number; subscriptions?: Subscription[];
};
type Installed = { id: string; build: number; sha256?: string };
export type Change = { kind: "install" | "update"; pkg: Offer } | { kind: "remove"; pkg: Installed };
type Live = () => boolean;
const catalog = signal<Catalog>();
const installed = signal<Installed[]>([]);
const offers = signal<Remote[]>([]);
const status = signal("");
const problem = signal("");
let revision = 0;
const activationFailures = new Map<string, string>();

export const loading = () => status();
export const error = () => problem();
export const configured = () => catalog()?.enabled;
export const github = () => !!catalog()?.github;
export const rejected = () => catalog()?.rejected ?? 0;
export const available = () => web ? !!webImporter() : !!nativeLoader();
const subscriptions = () => catalog()?.subscriptions ?? [];
export const subscription = (id: string) => subscriptions().find((s) => s.id === id);
export const hasUpdates = () => subscriptions().some((s) => s.policy !== "pinned");
const current = (id: string) => installed().find((item) => item.id === id);
export const rows = computed(() => {
  const packages = catalog()?.items ?? [];
  const ids = new Set([...installed().map((item) => item.id), ...packages.map((item) => item.id)]);
  return [...ids].map((id) => {
    const sub = subscription(id);
    const pkg = sub ? offers().find((item) => item.id === id && item.source === sub.source)
      : packages.find((item) => item.id === id);
    return { id, pkg, current: current(id), running: !!registered(id), sub };
  });
});

function loadNativeState() {
  if (!web) installed.set(nativeLoader()?.list() ?? []);
}

async function withStatus(message: string, work: (live: Live) => Promise<void>, background = false) {
  if (status()) return;
  const request = ++revision;
  const generation = epoch();
  const live = () => revision === request && generation === epoch();
  status.set(message);
  if (!background) problem.set("");
  try {
    await work(live);
  } catch (e) {
    if (live() && !background) problem.set(message === "正在读取插件清单"
      ? "无法读取插件清单，请检查本机服务后刷新。"
      : message === "正在查找插件" && e instanceof ApiError
        ? e.message : "操作未完成。请刷新清单，核对安装状态及插件兼容性。");
  } finally {
    if (request === revision) {
      loadNativeState();
      status.set("");
    }
  }
}

async function sync(live: Live) {
  const next = await api<Catalog>("extensions/list");
  if (!live()) return;
  if (web) await restoreWeb(next.installed, live);
  if (!live()) return;
  batch(() => {
    catalog.set(next);
    if (web) installed.set(next.installed);
    else loadNativeState();
  });
}

export function refresh() {
  if (available()) return withStatus("正在读取插件清单", sync);
}

export function search(source: string, display: (next: Change | string[]) => void) {
  return withStatus("正在查找插件", async live => {
    const { items, choices } = await resolve(source.trim());
    if (!live()) return;
    if (choices?.length) return display(choices);
    const pkg = items[0];
    if (!pkg || items.length !== 1 || (current(pkg.id)?.build ?? 0) >= pkg.build || !(await compatible(pkg))) {
      if (live()) problem.set("没有可安装的新构建，请检查插件版本或宿主兼容性。");
      return;
    }
    if (!live()) return;
    const sub = subscription(pkg.id);
    if (current(pkg.id) && sub?.source.split("@")[0] !== pkg.source.split("@")[0]) {
      problem.set("已有同名插件，请卸载后再更换来源。");
      return;
    }
    display({ kind: current(pkg.id) ? "update" : "install", pkg });
  });
}

function forgetOffer(id: string) {
  offers.update(all => all.filter(item => item.id !== id));
}

export function changePolicy(id: string, policy: Policy) {
  return withStatus("正在保存更新偏好", async live => {
    await confirm("policy", { id, policy });
    if (!live()) return;
    if (policy === "pinned") forgetOffer(id);
    await sync(live);
  });
}

async function install(pkg: Offer, policy: Policy, live: Live) {
  try {
    await deploy(pkg, policy, live);
  } catch (e) {
    if (live() && githubOffer(pkg)) {
      const ticket = { ticket: pkg.ticket };
      if (e instanceof ActivationError) {
        if (subscription(pkg.id)) activationFailures.set(pkg.id, pkg.sha256);
        await confirm("failed", ticket);
        if (live()) await sync(live);
      } else {
        // A network or verification error can be retried with a fresh ticket.
        await confirm("discard", ticket).catch(() => {});
      }
    }
    throw e;
  }
  if (!live()) return;
  activationFailures.delete(pkg.id);
  forgetOffer(pkg.id);
  if (web) installed.update(all => [...all.filter(item => item.id !== pkg.id), pkg]);
  if (githubOffer(pkg)) await sync(live);
}

export async function applyChange(change: Change, policy: Policy = "notify") {
  await withStatus(change.kind === "remove" ? "正在卸载插件" : "正在启用插件", async live => {
    if (change.kind !== "remove") return install(change.pkg, policy, live);
    const { id, sha256 } = change.pkg;
    if (!web) {
      await uninstallNative(id);
      if (live() && subscription(id)) await confirm("unsubscribe", { id });
    } else {
      await confirm("remove", { id, sha256 });
      if (!live()) return;
      await removeWeb(id);
      if (live()) installed.update(all => all.filter(item => item.id !== id));
    }
    if (!live()) return;
    activationFailures.delete(id);
    forgetOffer(id);
    if (subscription(id)) await sync(live);
  });
}

const idle = () => ready() && !panel() && !busy() && !engagedSessions().length && !ask();
const scheduled = (sub: Subscription) => sub.policy === "auto" || sub.policy === "notify";
const interval = computed(() => github() && subscriptions().some(scheduled)
  ? Math.min(86400000, Math.max(1000, catalog()?.checkIntervalMs ?? 21600000)) : 0);

function matches(sub: Subscription) {
  const item = current(sub.id);
  return item && item.build === sub.build && (!web || item.sha256 === sub.sha256) && registered(sub.id);
}

// Refresh subscriptions before a background pass. A second window may have
// changed a policy or removed a plugin. A failure in one feed must not stall the rest.
export function checkUpdates(background = false) {
  return withStatus("正在检查更新", async live => {
    await sync(live);
    let errors = 0;
    for (const sub of subscriptions()) {
      if (!live() || (background && !idle())) return;
      if (sub.policy === "pinned" || (background && !scheduled(sub)) || !matches(sub)) continue;
      try {
        const { items } = await resolve(sub.source);
        if (!live()) return;
        const pkg = items.find(item => item.id === sub.id && item.source === sub.source);
        // A second window may have pinned or removed this plugin while
        // another feed was being checked in the same background pass.
        if (!pkg || pkg.build <= sub.build || (background && (!sub.revision || pkg.revision !== sub.revision))) {
          forgetOffer(sub.id);
          continue;
        }
        if (background && (sub.failedSha256 === pkg.sha256 || activationFailures.get(sub.id) === pkg.sha256))
          continue;
        if (!(await compatible(pkg)) || !live()) continue;
        const known = offers().some(item => item.id === pkg.id && item.sha256 === pkg.sha256);
        offers.update(all => [...all.filter(item => item.id !== pkg.id), pkg]);
        if (background && sub.policy === "auto" && idle() && matches(sub)) {
          await install(pkg, sub.policy, live);
          if (live()) tell(pkg.name + " 已更新到 " + pkg.version);
        } else if (background && !known) tell(pkg.name + " 有可用更新");
      } catch (error) {
        errors++;
        if (background && live() && error instanceof ActivationError) tell(sub.source + " 更新失败，请查看界面插件。");
      }
    }
    if (!background && live()) {
      if (errors) problem.set(errors + " 个更新源检查失败，请稍后重试。");
      else if (!offers().length) tell("没有可用更新");
    }
  }, background);
}

/** Pairing credentials are committed only after loading the workspace. */
export function observeExtensions() {
  effect(() => {
    const paired = !!(instance() && pairing());
    untracked(() => {
      revision++;
      status.set("");
      problem.set("");
      catalog.set(undefined);
      offers.set([]);
      activationFailures.clear();
      if (web) installed.set([]);
      else loadNativeState();
      if (paired) void refresh();
    });
  });
  effect(() => {
    const delay = interval();
    if (!delay) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const check = idle() && !loading();
      if (check) await checkUpdates(true);
      if (!stopped) timer = setTimeout(run, check ? delay : 1000);
    };
    timer = setTimeout(run, Math.min(30000, delay));
    return () => { stopped = true; clearTimeout(timer); };
  });
}
