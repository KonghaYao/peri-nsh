import type { ExtensionsModule } from "nsh/extensions";
import { hostApi, publish, registered, type Registration } from "./registry";

export type NativeLoader = ExtensionsModule;
let loader: NativeLoader | undefined;
let started: Promise<void> | undefined;
let pending: { id?: string; items: Map<string, Registration> } | undefined;

const api = hostApi((candidate) => {
  if (!pending || (pending.id !== undefined && pending.id !== candidate.id))
    throw Error("插件标识与安装包不一致");
  // After a failed native upgrade NSH reactivates the original module with
  // the same host API. Its registration supersedes the failed candidate.
  pending.items.set(candidate.id, candidate);
});

export const nativeLoader = () => loader;

/** Invoke once at app startup. Web restores its packages after pairing. */
export function setupExtensions(native?: NativeLoader): Promise<void> {
  if (!native) return Promise.resolve();
  if (started) return started;
  loader = native;
  started = boot(native);
  return started;
}

async function boot(native: NativeLoader) {
  const items = new Map<string, Registration>();
  pending = { items };
  try {
    const results = await native.activate(api);
    for (const result of results) {
      const item = items.get(result.id);
      if (result.ok && item && !item.released) publish(item);
    }
  } finally {
    pending = undefined;
  }
}

export async function installNative(bytes: Uint8Array, id: string) {
  await started;
  if (!loader || pending) throw Error("桌面插件服务不可用或正在安装");
  const previous = registered(id);
  const items = new Map<string, Registration>();
  pending = { id, items };
  try {
    const result = await loader.install(bytes);
    const installed = items.get(id);
    if (result.id !== id) throw Error("安装包标识与清单不一致");
    if (!result.ok) {
      // If the previous module was disposed, NSH has already tried to
      // restore it. Only re-publish when it is still reported as live.
      if (previous?.released && installed && !installed.released &&
          loader.list().some((e) => e.id === id && (e.state === "running" || e.state === "trial")))
        publish(installed);
      throw Error("桌面插件启用失败，请检查安装包");
    }
    if (!installed) throw Error("插件没有注册界面");
    publish(installed);
  } finally {
    pending = undefined;
  }
}

export async function uninstallNative(id: string) {
  await started;
  if (!loader || pending) throw Error("桌面插件服务不可用或正在安装");
  await loader.uninstall(id);
  registered(id)?.release();
}
