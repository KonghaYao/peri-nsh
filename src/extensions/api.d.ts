import type { JSX } from "nsh";

/** Public contract for a signed Peri UI extension targeting host API 1.0. */
export interface PeriUiApi {
  /** Workbench controls share the user's current appearance and input idiom. */
  readonly ui: {
    /** Render a named, keyboard-accessible action in a plugin panel. */
    Button(props: { label: string; disabled?: boolean; onPress(): void }): JSX.Element;
  };
  /** Call once as the last step in activation. Return its disposer to the loader. */
  register(contribution: Contribution): () => void;
}

/** One plugin owns all of its actions and panels, installed together. */
export interface Contribution {
  /** Must equal the id of the signed package. */
  id: string;
  /** Version of the host API used to build this module. */
  api: "1.0";
  /** Header entries. The host also makes every entry available in the plugin list. */
  actions: readonly HeaderAction[];
  /** Optional home prompt. Applied only after an explicit selection in this window. */
  replacement?: { target: "core.review"; label: string; prompt: string };
  /** Content factories for this plugin's dialogs. */
  panels: readonly Panel[];
}

/** An action addresses a panel in the same extension. */
export interface HeaderAction {
  /** Stable local key. */
  id: string;
  /** Visible control name. */
  label: string;
  /** The local id of the panel to open. */
  panelId: string;
  /** Lower numbers sort first. Defaults to 100. */
  order?: number;
}

/** A new panel instance is created on each visit. */
export interface Panel {
  /** Stable local key. */
  id: string;
  /** Visible dialog title. */
  title: string;
  /** Construct content once per visit. Read reactive values in JSX bindings. */
  render(context: PanelContext): JSX.Element;
}

/** These operations expire on close, workspace change, upgrade and removal. */
export interface PanelContext {
  /** Whether the current project or conversation can accept a prompt now. */
  appendEnabled(): boolean;
  /** Append text to the current draft and close on success. Never sends input. */
  appendPrompt(options: { text: string }): boolean;
}
