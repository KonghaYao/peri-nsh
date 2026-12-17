import { createHash } from "crypto";
import { readdir, readFile, rename, rmdir, unlink } from "fs/promises";
import process from "process";
import { Storage } from "nsh";
import { workspaceKey } from "./snapshot";

// NSH's web storage prefixes entries with the app id. Older builds stored the
// whole workspace under `peri.nsh.mini:<cwd>`, and desktop builds kept
// immutable snapshots under `<dataDir>/workspaces/<sha256(key)>/current/<uuid>`
// with the JSON at `<dataDir>/workspaces/<sha256(key)>/<uuid>.json`.
// Read them once when the bridge has no record, then archive/remove the old
// copies after a successful migration.
const APP_ID = "dev.peri-code.workspace";
const UUID = /^[a-f0-9-]{36}$/;
const UUID_JSON = /^[a-f0-9-]{36}\.json$/;

type LocalStore = {
  getItem(key: string): string | null;
  removeItem?(key: string): void;
};
type FsError = { code?: string };

function codeOf(error: unknown) {
  const value = error as (FsError & { message?: string }) | null;
  if (!value) return undefined;
  if (value.code && value.code !== "ERR_NSH_HOST_ERROR") return value.code;
  if (
    value.message &&
    ["ENOENT", "EACCES", "EEXIST", "ENOTEMPTY", "EPERM", "EISDIR", "ENOTDIR"].includes(value.message)
  ) {
    return value.message;
  }
  return value.code;
}

function backing(): LocalStore | null {
  try {
    const store = (globalThis as unknown as { localStorage?: LocalStore }).localStorage;
    return store && typeof store.getItem === "function" ? store : null;
  } catch {
    return null;
  }
}

async function removeStorageKey(path: string) {
  const key = workspaceKey(path);
  const slot = "nsh:" + APP_ID + ":" + key;
  try {
    await Storage.removeItem(key);
  } catch {
    // Best effort cleanup of the old NSH storage entry.
  }
  const store = backing();
  if (store) {
    try {
      store.removeItem?.(slot);
    } catch {
      // Best effort cleanup of the old backing browser entry.
    }
  }
}

export async function clearLegacyStorage(path: string) {
  await removeStorageKey(path);
}

export class LegacyWorkspaceError extends Error {
  readonly raw?: string;
  constructor(message: string, raw?: string) {
    super(message);
    this.name = "LegacyWorkspaceError";
    this.raw = raw;
  }
}

export type LegacyWorkspace = {
  raw: string | null;
  source: "desktop" | "storage" | "";
  remove(): Promise<void>;
};

type DesktopSnapshot = {
  raw: string;
  dir: string;
  current: string;
  entry: string;
  id: string;
  markerPath: string;
  snapshotPath: string;
};

async function readDesktopSnapshot(path: string): Promise<DesktopSnapshot | null> {
  const dataDir = process.dataDir;
  if (!dataDir) return null;
  const key = workspaceKey(path);
  const dir = dataDir + "/workspaces/" + createHash("sha256").update(key).digest("hex");
  const current = dir + "/current";
  let names: string[];
  try {
    names = await readdir(current);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw new LegacyWorkspaceError(
      "旧桌面工作区记录无法读取，已保留原数据（" + (codeOf(error) || "读取失败") + "）",
    );
  }
  if (names.length !== 1) throw new LegacyWorkspaceError("工作区版本无法识别，已保留原数据");
  const entry = names[0];
  if (UUID_JSON.test(entry)) {
    const id = entry.slice(0, -5);
    const markerPath = current + "/" + entry;
    let snapshotPath = markerPath;
    let raw: string;
    try {
      raw = await readFile(snapshotPath, "utf8");
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        throw new LegacyWorkspaceError(
          "旧桌面工作区快照无法读取，已保留原数据（" + (codeOf(error) || "读取失败") + "）",
        );
      }
      snapshotPath = dir + "/" + id + ".json";
      try {
        raw = await readFile(snapshotPath, "utf8");
      } catch (next) {
        throw new LegacyWorkspaceError(
          "旧桌面工作区快照无法读取，已保留原数据（" + (codeOf(next) || "读取失败") + "）",
        );
      }
    }
    return { raw, dir, current, entry, id, markerPath, snapshotPath };
  }
  if (!UUID.test(entry)) throw new LegacyWorkspaceError("工作区版本无法识别，已保留原数据");
  let id = entry;
  let snapshotPath = dir + "/" + id + ".json";
  let raw: string;
  try {
    raw = await readFile(snapshotPath, "utf8");
  } catch (error) {
    if (codeOf(error) !== "ENOENT") {
      throw new LegacyWorkspaceError(
        "旧桌面工作区快照无法读取，已保留原数据（" + (codeOf(error) || "读取失败") + "）",
      );
    }
    // A concurrent desktop commit may have retired the file between listing
    // and opening it. Retry once against the new marker, never a stale backup.
    let nextNames: string[];
    try {
      nextNames = await readdir(current);
    } catch (next) {
      throw new LegacyWorkspaceError(
        "旧桌面工作区快照无法读取，已保留原数据（" + (codeOf(next) || "读取失败") + "）",
      );
    }
    if (nextNames.length === 1 && UUID.test(nextNames[0]) && nextNames[0] !== entry) {
      id = nextNames[0];
      snapshotPath = dir + "/" + id + ".json";
      try {
        raw = await readFile(snapshotPath, "utf8");
      } catch (next) {
        throw new LegacyWorkspaceError(
          "旧桌面工作区快照无法读取，已保留原数据（" + (codeOf(next) || "读取失败") + "）",
        );
      }
    } else {
      throw new LegacyWorkspaceError("旧桌面工作区快照无法读取，已保留原数据（ENOENT）");
    }
  }
  return {
    raw,
    dir,
    current,
    entry,
    id,
    markerPath: current + "/" + entry,
    snapshotPath,
  };
}

async function archiveDesktop(snapshot: DesktopSnapshot) {
  const targets = [snapshot.dir + ".migrated", snapshot.dir + ".migrated-" + Date.now()];
  for (const target of targets) {
    try {
      await rename(snapshot.dir, target);
      return;
    } catch (error) {
      if (!codeOf(error)) continue;
    }
  }
  // Last resort for a filesystem that refuses rename: remove only the files
  // that made up the migrated snapshot (the bridge record is already saved).
  try {
    await unlink(snapshot.markerPath);
    await unlink(snapshot.snapshotPath);
  } catch {
    return;
  }
  await rmdir(snapshot.current).catch(() => {});
  await rmdir(snapshot.dir).catch(() => {});
}

export async function openLegacyWorkspace(path: string): Promise<LegacyWorkspace> {
  const desktop = await readDesktopSnapshot(path);
  if (desktop) {
    return {
      raw: desktop.raw,
      source: "desktop",
      async remove() {
        await archiveDesktop(desktop).catch(() => {});
        await removeStorageKey(path);
      },
    };
  }
  const key = workspaceKey(path);
  const slot = "nsh:" + APP_ID + ":" + key;
  let raw: string | null = null;
  try {
    raw = await Storage.getItem(key);
  } catch {
    raw = null;
  }
  const store = backing();
  if (store) {
    try {
      const direct = store.getItem(slot);
      if (direct !== null) raw = direct;
    } catch {
      // Fall back to the NSH storage value read above.
    }
  }
  return {
    raw,
    source: raw === null ? "" : "storage",
    async remove() {
      await removeStorageKey(path);
    },
  };
}
