import { platform, UrlScheme } from "nsh";
import { port, pairing, instance } from "../state/connection";
import { tell } from "../state/shell";

export const web = platform.os === "web";
export type Address = { port: string; pairing: string; instance: string };
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfter?: number;
  readonly raw?: string;
  constructor(message: string, status: number, code?: string, retryAfter?: number, raw?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.raw = raw;
  }
}
export const live = (): Address => ({ port: port(), pairing: pairing(), instance: instance() });
export function origin(target = live()) {
  if (web) {
    const u = new URL(UrlScheme.url() || "http://127.0.0.1:49168/");
    if (u.hostname !== "127.0.0.1" || u.protocol !== "http:")
      throw Error("请使用本机 Peri 服务提供的地址打开网页");
    return u.origin;
  }
  if (!/^\d{1,5}$/.test(target.port) || +target.port < 1 || +target.port > 65535)
    throw Error("请填写本地服务端口");
  return "http://127.0.0.1:" + target.port;
}
export async function post(method: string, body: object, signal?: AbortSignal, target = live(), creationId?: string) {
  const r = await fetch(origin(target) + "/api/" + method, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Peri-Client": "nsh-1",
      ...(creationId ? { "Idempotency-Key": creationId } : {}),
      ...(target.instance ? { "X-Peri-Instance": target.instance } : {}),
      Authorization: "Bearer " + target.pairing.trim(),
    },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(30000),
  });
  if (!r.ok) {
    if (web && r.status === 401 && target.pairing === webSession()) webSession("");
    const text = await r.text();
    let details: { error?: unknown; code?: unknown; retryAfter?: unknown; raw?: unknown };
    try {
      details = JSON.parse(text);
    } catch {
      details = { error: text.slice(0, 200) };
    }
    const message = typeof details?.error === "string" && details.error
      ? details.error
      : "Peri 服务返回 HTTP " + r.status;
    const code = typeof details?.code === "string" && details.code ? details.code : undefined;
    const raw = typeof details?.raw === "string" ? details.raw : undefined;
    const headerRetry = r.headers.get("Retry-After");
    const rawRetry = details?.retryAfter ?? headerRetry;
    let retryAfter: number | undefined;
    if (typeof rawRetry === "number" && Number.isFinite(rawRetry)) retryAfter = rawRetry;
    else if (typeof rawRetry === "string" && rawRetry.trim() && Number.isFinite(Number(rawRetry))) {
      retryAfter = Number(rawRetry);
    }
    throw new ApiError(message, r.status, code, retryAfter, raw);
  }
  return r;
}
export async function api<T>(method: string, body: object = {}, target = live()): Promise<T> {
  return (await post(method, body, undefined, target)).json() as Promise<T>;
}
// Session storage is scoped to this tab and origin. Disabled storage only
// means the user will be asked to pair again after reloading.
export function webSession(token?: string) {
  const key = "peri.nsh.web-session";
  try {
    const tab = (globalThis as { sessionStorage?: {
      getItem(key: string): string | null;
      setItem(key: string, token: string): void;
      removeItem(key: string): void;
    } }).sessionStorage;
    if (token === undefined) return tab?.getItem(key) || "";
    if (token) tab?.setItem(key, token);
    else tab?.removeItem(key);
  } catch {
    if (token) tell("浏览器限制了临时存储，刷新时需要重新配对");
  }
  return "";
}
