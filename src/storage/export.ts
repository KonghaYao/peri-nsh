import process from "process";
import { writeFile, mkdir } from "fs/promises";
import { downloadText } from "../platform/browser";

export async function exportText(text: string, format: "md" | "json") {
  const file = "Peri-" + Date.now() + "." + format;
  const type = format === "json" ? "application/json" : "text/markdown";
  if (downloadText(text, file, type)) return "已请求下载 " + file;
  // On desktops NSH gives the app its own data directory. Never choose the Peri workspace
  // as an export destination, where a future task could inadvertently include the export.
  if (!process.dataDir) throw Error("当前平台没有应用数据目录，可复制文字保存");
  const folder = process.dataDir + "/exports";
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const loc = folder + "/" + file;
  await writeFile(loc, text);
  return "已保存到 " + loc;
}
