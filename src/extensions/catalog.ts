import { batch, computed, effect, signal, untracked } from "nsh";
import { api, post, web } from "../client/http";
import { instance, pairing } from "../state/connection";
import { epoch } from "../state/workspace";
import { nativeLoader, installNative, uninstallNative } from "./index";
import { registered } from "./registry";
import { activateWeb, removeWeb, restoreWeb, webImporter, type PackageRef } from "./web";

type Candidate = PackageRef & { name: string; version: string };
type Catalog = { enabled: boolean; rejected?: number; items: Candidate[]; installed: PackageRef[] };
type Installed = { id: string; build: number; sha256?: string };
export type Change = { kind: "install" | "update"; pkg: Candidate } | { kind: "remove"; pkg: Installed };

const catalog = signal<Catalog>();
const installed = signal<Installed[]>([]);
const status = signal("");
const problem = signal("");
let revision = 0;

export const loading = () => status();
export const error = () => problem();
export const configured = () => catalog()?.enabled;
export const rejected = () => catalog()?.rejected ?? 0;
export const available = () => web ? !!webImporter() : !!nativeLoader();
export const rows = computed(() => {
  const packages = catalog()?.items ?? [];
  const ids = new Set([...installed().map((item) => item.id), ...packages.map((item) => item.id)]);
  return [...ids].map((id) => {
    const pkg = packages.find((item) => item.id === id);
    const current = installed().find((item) => item.id === id);
    return { id, pkg, current, running: !!registered(id) };
  });
});

function loadNativeState() {
  if (!web) installed.set(nativeLoader()?.list() ?? []);
}

async function withStatus(message: string, work: (live: () => boolean) => Promise<void>) {
  if (status()) return;
  const request = ++revision;
  const generation = epoch();
  const live = () => revision === request && generation === epoch();
  status.set(message);
  problem.set("");
  try {
    await work(live);
  } catch {
    if (live()) problem.set(message === "正在读取插件清单"
      ? "无法读取插件清单，请检查本机服务后刷新。"
      : "操作未完成。请刷新清单，核对安装状态及插件兼容性。");
  } finally {
    if (request === revision) {
      loadNativeState();
      status.set("");
    }
  }
}

export function refresh() {
  if (!available()) return;
  return withStatus("正在读取插件清单", async (live) => {
    const next = await api<Catalog>("extensions/list");
    if (!live()) return;
    if (web) await restoreWeb(next.installed, live);
    if (!live()) return;
    batch(() => {
      catalog.set(next);
      if (web) installed.set(next.installed);
    });
  });
}

/** Pairing credentials are committed only after loading the workspace. */
export function observeExtensions() {
  effect(() => {
    if (!instance() || !pairing()) return;
    untracked(() => {
      revision++;
      status.set("");
      problem.set("");
      catalog.set(undefined);
      if (web) {
        installed.set([]);
        void refresh();
      } else loadNativeState();
    });
  });
}

export async function applyChange(change: Change) {
  await withStatus(change.kind === "remove" ? "正在卸载插件" : "正在启用插件", async (live) => {
    const { id, sha256 } = change.pkg;
    if (change.kind === "remove") {
      if (!web) return uninstallNative(id);
      const result = await api<{ ok: boolean }>("extensions/remove", { id, sha256 });
      if (!result.ok || !live()) throw Error("插件状态已变更");
      await removeWeb(id);
      if (live()) installed.update((all) => all.filter((item) => item.id !== id));
      return;
    }
    if (web) {
      await activateWeb(change.pkg, false, live);
      if (live()) installed.update((all) => [...all.filter((item) => item.id !== id), change.pkg]);
    } else {
      const bytes = await (await post("extensions/bytes", { sha256 })).arrayBuffer();
      if (live()) await installNative(new Uint8Array(bytes), id);
    }
  });
}
