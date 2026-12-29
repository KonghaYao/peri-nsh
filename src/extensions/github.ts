import { api, post, web } from "../client/http";
import { installNative, nativeOffer, updateNative } from "./index";
import { activateWeb, type PackageRef } from "./web";

export type Policy = "notify" | "auto" | "pinned" | "manual";
export type Subscription = PackageRef & { source: string; policy: Policy; revision: string; failedSha256?: string };
export type Candidate = PackageRef & { name: string; version: string };
export type Remote = Candidate & {
  source: string; url: string; native: boolean; ticket: string; size?: number; revision?: string;
};
export type Offer = Candidate | Remote;

export const githubOffer = (pkg: Offer): pkg is Remote => "ticket" in pkg;

// GitHub sources and candidate tickets are resolved by the paired bridge.
// Never take a URL, key, version or digest directly from an input field.
export async function resolve(source: string) {
  return api<{ choices: string[]; items: Remote[] }>("extensions/resolve", { source });
}

export async function compatible(pkg: Remote) {
  return web || !pkg.native || !!(await nativeOffer(pkg));
}

export async function confirm(method: string, body: object) {
  const result = await api<{ ok: boolean }>("extensions/" + method, body);
  if (!result.ok) throw Error("无法保存插件状态");
}

export async function deploy(pkg: Offer, policy: Policy, live: () => boolean) {
  const remote = githubOffer(pkg) ? pkg : undefined;
  const approval = { ticket: remote?.ticket, policy };
  // Revalidate the ticket after confirmation, before NSH can stage a native
  // download. For Web and delegated downloads the bridge also stages bytes.
  if (remote) await confirm("stage", approval);
  if (!live()) return;
  if (!web && remote?.native) {
    await updateNative(remote, live);
  } else {
    if (web) {
      // Web commits the staged subscription atomically with extensions/accept.
      await activateWeb(pkg, false, live);
      return;
    }
    const bytes = await (await post("extensions/bytes", {
      sha256: pkg.sha256, ...(remote ? { ticket: remote.ticket } : {}),
    })).arrayBuffer();
    if (live()) await installNative(new Uint8Array(bytes), pkg.id, remote);
  }
  if (remote && live()) await confirm("installed", approval);
}
