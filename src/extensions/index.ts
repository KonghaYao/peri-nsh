import type { ExtensionsModule } from "nsh/extensions";
import type { checkForExtension, downloadExtension } from "nsh/updater";
import { hostApi, publish, registered, type Registration } from "./registry";

export type NativeLoader = ExtensionsModule;
type NativeUpdater = {
  checkForExtension: typeof checkForExtension;
  downloadExtension: typeof downloadExtension;
};
type Feed = { id: string; url: string; build: number; version: string; size?: number };
let loader: NativeLoader | undefined;
let updater: NativeUpdater | undefined;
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
export function setupExtensions(native?: NativeLoader, updates?: NativeUpdater): Promise<void> {
  if (!native) return Promise.resolve();
  if (started) return started;
  loader = native;
  updater = updates;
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

// NSH permits one updater call at a time, including during a workspace switch.
let tail: Promise<void> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = tail.then(task);
  tail = result.then(() => {}, () => {});
  return result;
}

async function check(feed: Feed) {
  await started;
  if (!updater) throw Error("请使用支持 GitHub 更新的桌面发行版");
  const found = await updater.checkForExtension(feed.id, { url: feed.url });
  if (found && (found.id !== feed.id || found.build !== feed.build || found.version !== feed.version ||
      (feed.size !== undefined && found.size !== feed.size)))
    throw Error("发布信息已变更，请重新检查更新");
  return found;
}

export const nativeOffer = (feed: Feed) => exclusive(() => check(feed));

export function updateNative(feed: Feed, live: () => boolean) {
  return exclusive(async () => {
    // Recheck after user approval. A prior check may have been for a different
    // plugin. NSH stages downloaded builds for next start, so never prefetch.
    const found = await check(feed);
    if (!found || !live()) throw Error("更新已失效，请重新检查");
    await updater!.downloadExtension(found);
    await activateNative(feed.id, feed.id, feed);
  });
}

export const installNative = (bytes: Uint8Array, id: string, feed?: Feed) =>
  exclusive(() => activateNative(bytes, id, feed));

export class ActivationError extends Error {}

async function activateNative(source: Uint8Array | string, id: string, feed?: Feed) {
  await started;
  if (!loader || pending) throw Error("桌面插件服务不可用或正在安装");
  const previous = registered(id);
  const items = new Map<string, Registration>();
  pending = { id, items };
  try {
    const result = await loader.install(source);
    const installed = items.get(id);
    if (result.id !== id) throw Error("安装包标识与清单不一致");
    if (!result.ok) {
      // If the previous module was disposed, NSH has already tried to
      // restore it. Only re-publish when it is still reported as live.
      if (previous?.released && installed && !installed.released &&
          loader.list().some((e) => e.id === id && (e.state === "running" || e.state === "trial")))
        publish(installed);
      throw new ActivationError("桌面插件启用失败，请检查安装包");
    }
    if (!installed || installed.released) throw new ActivationError("插件没有注册界面");
    if (feed && !loader.list().some(e => e.id === id && e.build === feed.build && e.version === feed.version &&
        (e.state === "running" || e.state === "trial"))) throw Error("桌面插件版本与清单不一致");
    publish(installed);
  } finally {
    pending = undefined;
  }
}

export function uninstallNative(id: string) {
  return exclusive(async () => {
    await started;
    if (!loader || pending) throw Error("桌面插件服务不可用或正在安装");
    await loader.uninstall(id);
    registered(id)?.release();
  });
}
