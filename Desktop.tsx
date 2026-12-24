// Native-only entry. The Web bundle must never import nsh/extensions.
import { Extensions } from "nsh/extensions";
import { checkForExtension, downloadExtension } from "nsh/updater";
import { setupExtensions } from "./src/extensions/index";
import "./App";

void setupExtensions(Extensions, { checkForExtension, downloadExtension })
  .catch((error) => console.warn("插件恢复失败", error));
