import { platform } from "nsh";

type DownloadLink = { href: string; download: string; click(): void };
type DownloadHost = { document?: { createElement(tag: string): DownloadLink } };
type ShareHost = {
  navigator?: { share?: (data: { title: string; text: string }) => Promise<void> };
};

export type SystemShare = (data: { title: string; text: string }) => Promise<void>;

/**
 * Starts a browser download of `text`, the web export path. Returns false where
 * there is no web document so the caller falls back to its native save path.
 */
export function downloadText(text: string, file: string, type: string): boolean {
  if (platform.os !== "web") return false;
  const dom = (globalThis as unknown as DownloadHost).document;
  if (!dom) return false;
  const link = dom.createElement("a");
  const u = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  link.href = u;
  link.download = file;
  link.click();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
  return true;
}

/** The browser's system share sheet, or null where the host has none. */
export function systemShare(): SystemShare | null {
  try {
    const system = (globalThis as unknown as ShareHost).navigator;
    if (!system || typeof system.share !== "function") return null;
    return async (data) => {
      if (typeof system.share !== "function") return;
      await system.share(data);
    };
  } catch {
    return null;
  }
}
