import { View, signal } from "nsh";
import { exportText } from "../../storage/export";
import { connect, web, pending, setPending } from "../../client/api";
import { unreadable, activeThread, busy, current, ready } from "../../state/workspace";
import { close, fail, show, tell } from "../../state/shell";
import { cwd, miniMode, pairing, port } from "../../state/connection";
import { model, setModel } from "../../state/drafts";
import { Explain } from "../../ui/form";
import { Button, Field, ListItem, Separator } from "../../ui/index";

export function Connect() {
  const address = signal(port()),
    secret = signal(web ? "" : pairing());
  setPending("");
  return (
    <View>
      <Explain>
        {cwd() ? "当前工作区 · " + cwd() : "连接后，可以继续这个工作区里的会话。"}
      </Explain>
      <If when={!web}>
        <Field label="本机端口" value={address()} onChange={address.set} />
      </If>
      <Field
        label={web ? "本次配对码" : "桌面配对码"}
        masked
        placeholder={web ? "仅在服务重启后需要填写" : "从启动服务的终端复制"}
        value={secret()}
        onChange={secret.set}
      />
      <Explain>
        {miniMode() === "managed" ? "由客户端启动 Mini，退出启动器时一起关闭。" :
          miniMode() === "external" ? "已连接外部 Mini。退出客户端不会关闭该服务。" :
          "桌面配对码仅用于连接本机启动器。"}
      </Explain>
      <Button
        variant="primary"
        label={busy() ? "正在连接…" : ready() ? "重新连接" : "连接本机 Peri"}
        onPress={() => void connect(address(), web && !secret().trim() ? pairing() : secret())}
        disabled={busy() || !!activeThread()}
        style={{ marginHorizontal: 8, marginTop: 10 }}
      />
      <ListItem label="Peri 会话" icon="clock-3" onPress={() => show("history")} />
      <If when={pending()}>
        <Explain>{pending()}</Explain>
      </If>
      <If when={unreadable() !== null}>
        <ListItem
          label="导出未读取的记录"
          icon="download"
          onPress={() =>
            void exportText(unreadable() || "", "json")
              .then(tell)
              .catch(fail)
          }
        />
      </If>
      <Separator />
      <Explain>
        会话在 Mini 的独立目录执行工具。项目目录用于区分工作区，文件需要主动添加。请只在信任的设备上使用。
      </Explain>
    </View>
  );
}

export function Models() {
  const value = signal(model());
  const done = () => {
    if (current() || busy()) return;
    setModel(value());
    close();
  };
  return (
    <View>
      <Explain>仅用于即将创建的会话。填写模型服务支持的完整 ID，留空使用 Mini 默认模型。</Explain>
      <Field label="模型 ID" value={value()} onChange={value.set} placeholder="Mini 默认模型" onSubmit={done} />
      <Button variant="primary" label="应用于新会话" onPress={done} disabled={busy() || !!current()} style={{ marginHorizontal: 8, marginTop: 10 }} />
    </View>
  );
}
