import { signal } from "nsh";

export const miniMode = signal<"managed" | "external" | "">("");
export const desktopAvailable = signal(false);
export const pairing = signal("");
export const port = signal("49168");
export const cwd = signal("");
export const instance = signal("");
