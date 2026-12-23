import { signal } from "nsh";

type MiniMode = "managed" | "external" | "";

const miniModeState = signal<MiniMode>("");
const desktopAvailableState = signal(false);
const pairingState = signal("");
const portState = signal("49168");
const cwdState = signal("");
const instanceState = signal("");

/** The connected Mini's mode (tracked where it is read). */
export const miniMode = () => miniModeState();
/** Whether this connection has a desktop app configured (tracked where it is read). */
export const desktopAvailable = () => desktopAvailableState();
/** The pairing secret for the current connection (tracked where it is read). */
export const pairing = () => pairingState();
/** The local Mini port (tracked where it is read). */
export const port = () => portState();
/** The connected workspace directory (tracked where it is read). */
export const cwd = () => cwdState();
/** The connected Mini instance id (tracked where it is read). */
export const instance = () => instanceState();

export function setMiniMode(next: MiniMode) {
  miniModeState.set(next);
}
export function setDesktopAvailable(available: boolean) {
  desktopAvailableState.set(available);
}
export function setPairing(next: string) {
  pairingState.set(next);
}
export function setPort(next: string) {
  portState.set(next);
}
export function setCwd(next: string) {
  cwdState.set(next);
}
export function setInstance(next: string) {
  instanceState.set(next);
}
