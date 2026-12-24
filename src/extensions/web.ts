import { api } from "../client/http";
import type { PeriUiApi } from "./api";
import { ActivationError } from "./index";
import { hostApi, publish, type Registration } from "./registry";

export type PackageRef = { id: string; build: number; sha256: string };
type Receipt = PackageRef & { host: string; digest: string };
type Disposer = () => void | Promise<void>;
type Activate = (api: PeriUiApi) => Disposer | Promise<Disposer>;
type WebHost = { periImportExtension?: (receipt: Receipt) => Promise<Activate> };
type Running = { sha256: string; entry: Registration; dispose: Disposer };
const active = new Map<string, Running>();

export const webImporter = () => (globalThis as WebHost).periImportExtension;

async function release(old?: Running) {
  if (!old) return;
  old.entry.release();
  try {
    await old.dispose();
  } catch {
    // A plugin cleanup failure must not prevent removal of its registrations.
    console.warn("界面插件清理失败", old.entry.id);
  }
}

export async function removeWeb(id: string) {
  const old = active.get(id);
  active.delete(id);
  await release(old);
}

/** Keep the working generation visible until both activation and persistence succeed. */
export async function activateWeb(pkg: PackageRef & { ticket?: string }, restore: boolean, live: () => boolean) {
  const load = webImporter();
  if (!load) throw Error("请从本机服务打开已打包的工作台");
  const { id, sha256, build } = pkg;
  const old = active.get(id);
  if (old?.sha256 === sha256) return;
  const receipt = await api<Receipt>("extensions/prepare", {
    sha256, ...(!restore && pkg.ticket ? { ticket: pkg.ticket } : {}),
  });
  if (receipt.id !== id || receipt.build !== build || receipt.sha256 !== sha256 || !live())
    throw Error("安装包已更改，请刷新清单");
  const activate = await load(receipt);
  if (!live()) return;
  let candidate: Registration | undefined;
  let open = true;
  const host = hostApi((next) => {
    if (!open || candidate || next.id !== id) throw Error("插件重复注册或标识不符");
    candidate = next;
  });
  let dispose: Disposer | undefined;
  try {
    try {
      dispose = await activate(host);
    } catch {
      throw new ActivationError("插件启用失败");
    }
    open = false;
    if (typeof dispose !== "function" || !candidate || candidate.released)
      throw new ActivationError("请在启用时注册界面并返回清理函数");
    if (!live()) throw Error("工作区已切换");
    if (!restore) {
      const result = await api<{ ok: boolean }>("extensions/accept", { sha256, digest: receipt.digest });
      if (!result.ok) throw Error("无法保存安装状态");
    }
    if (!live()) throw Error("工作区已切换");
    publish(candidate);
    active.set(id, { sha256, entry: candidate, dispose });
  } catch (error) {
    open = false;
    candidate?.release();
    if (typeof dispose === "function") await dispose();
    throw error;
  }
  await release(old);
}

export async function restoreWeb(packages: PackageRef[], live: () => boolean) {
  for (const id of [...active.keys()]) {
    if (!live()) return;
    if (!packages.some((p) => p.id === id)) await removeWeb(id);
  }
  for (const pkg of packages) {
    if (!live()) return;
    try {
      await activateWeb(pkg, true, live);
    } catch {
      // Another window may have changed the accepted build. Don't display
      // an old generation as though it were the one restored from disk.
      if (live()) await removeWeb(pkg.id);
    }
  }
}
