import { Text, View, signal, token } from "nsh";
import { uid, type Source } from "../../domain";
import { addToDraft, close, panel, show, setSourceId, setTab, fail } from "../../state/shell";
import { data, project } from "../../state/workspace";
import { draft, sourceGroup } from "../../state/drafts";
import { addFiles, collectSource, removeSource, saveSource, selected, toggleSource } from "../../workspace/sources";
import { browse, copy } from "../../client/system";
import { Explain } from "../../ui/form";
import { row } from "../../ui/controls";
import { Button, Empty, Field, ListItem, Separator } from "../../ui/index";

const kind = signal<Source["kind"]>("note");
const attachNew = signal(true);
const limits =
  "单个文件最多 1 MiB，每次最多 8 个、合计 2 MiB。工作区资料总上限为 3 MiB。发送时消息和附件编码后合计最多 1 MiB。";
const location = (id: string) => data().projects.find((p) => p.id === id)?.title || "未分组";
function startNote(link: boolean, attach: boolean) {
  kind.set(link ? "link" : "note");
  attachNew.set(attach);
  setSourceId("");
  show("note");
}
export function Add() {
  const attach = addToDraft;
  return (
    <View>
      <ListItem
        label="上传文本文件"
        detail="UTF-8 文本或代码"
        icon="paperclip"
        onPress={() => void addFiles(attach()).catch(fail)}
      />
      <ListItem label="添加链接" icon="globe" onPress={() => startNote(true, attach())} />
      <ListItem label="粘贴文字" icon="text-quote" onPress={() => startNote(false, attach())} />
      <Separator />
      <ListItem label="从资料空间选择" icon="files" onPress={() => show(attach() ? "files" : "collect")} />
      <Explain>
        {attach() ? "文件保存在本机，选中的内容会随消息一起发送。" : "添加到项目的资料不会自动附到消息中。"}
      </Explain>
      <Explain>{limits}</Explain>
    </View>
  );
}
export function Note() {
  const old = selected(),
    link = kind() === "link";
  const name = signal(old?.title || "");
  const content = signal(old?.body || "");
  const submit = () =>
    saveSource(
      {
        id: old?.id || uid(),
        project: old?.project ?? sourceGroup(),
        kind: kind(),
        title: name() || (link ? content().trim() : ""),
        body: content().trim(),
      },
      attachNew(),
    );
  return (
    <View>
      <Field
        label="名称"
        autoFocus
        value={name()}
        onChange={name.set}
        placeholder={link ? "默认使用网址" : "例如，项目验收标准"}
      />
      <Field
        label={link ? "网址" : "正文"}
        placeholder={link ? "https://" : "在这里粘贴文字"}
        multiline={!link}
        value={content()}
        onChange={content.set}
        onSubmit={submit}
      />
      <If when={link}>
        <Explain>仅引用网址，不自动访问网页。</Explain>
      </If>
      <Button variant="primary" label="保存来源" onPress={submit} disabled={!content().trim() || (!link && !name().trim())} style={{ marginHorizontal: 8, marginTop: 10 }} />
    </View>
  );
}
export function Files() {
  const all = panel() === "libraries";
  const pick = panel() === "files";
  const collect = panel() === "collect";
  const manage = panel() === "manage";
  const q = signal("");
  const items = () => {
    const list = collect
      ? data().sources.filter((s) => s.project !== sourceGroup())
      : all
        ? data().sources
        : data().sources.filter((s) => s.project === sourceGroup());
    const query = q().trim().toLowerCase();
    return list.filter((s) => s.title.toLowerCase().includes(query));
  };
  return (
    <View>
      <If when={collect}>
        <Explain>
          选择一份资料复制到「{project()?.title}」。原件保留，副本可单独编辑，不会附到当前消息中。
        </Explain>
      </If>
      <If when={manage}>
        <Explain>仅管理「{project()?.title}」中的资料。添加资料不会自动附到消息中。</Explain>
      </If>
      <Field label="查找资料" placeholder="按名称搜索" value={q()} onChange={q.set} />
      <If when={!collect}>
        <View style={{ ...row, marginHorizontal: 3, gap: 5 }}>
          <Button
            label="上传"
            icon="paperclip"
            iconSize={16}
            textSize={13}
            onPress={() => void addFiles(pick).catch(fail)}
          />
          <Button
            label="链接"
            icon="globe"
            iconSize={16}
            textSize={13}
            onPress={() => startNote(true, pick)}
          />
          <Button
            label="文字"
            icon="text-quote"
            iconSize={16}
            textSize={13}
            onPress={() => startNote(false, pick)}
          />
        </View>
        <If when={manage}>
          <ListItem label="从资料空间选择" icon="files" onPress={() => show("collect")} />
        </If>
        <If when={all}>
          <Explain>新资料将保存到「{location(sourceGroup())}」。</Explain>
        </If>
        <Explain>{limits}</Explain>
      </If>
      <Separator />
      <Each of={items()} key={(s) => s.id}>
        {(s) => (
          <ListItem
            label={s().title}
            detail={
              all || collect ? location(s().project) : s().body.slice(0, 90)
            }
            icon={s().kind === "link" ? "globe" : "file-text"}
            selected={pick && draft().sources.includes(s().id)}
            onPress={() => {
              if (collect) collectSource(s());
              else if (pick) toggleSource(s());
              else {
                setSourceId(s().id);
                show("source");
              }
            }}
          />
        )}
      </Each>
      <If when={!items().length}>
        <Empty
          title="还没有匹配的资料"
          detail={collect ? "这里会列出其他项目和未归组的资料。" : "可从本机上传，或新建一条笔记。"}
          icon="files"
        />
      </If>
      <If when={pick}>
        <Button variant="primary" label={"完成 · 已选 " + draft().sources.length + " 项"} onPress={close} style={{ marginHorizontal: 8, marginTop: 10 }} />
      </If>
    </View>
  );
}
export function SourceView() {
  const s = selected()!;
  const confirm = signal(false);
  const used = () => draft().sources.includes(s.id);
  return (
    <View>
      <Text style={{ color: token("foreground"), fontSize: 18, fontWeight: 550, margin: 10 }}>{s.title}</Text>
      <If when={s.project !== sourceGroup()}>
        <Explain>
          这份资料来自「{location(s.project)}」，当前消息属于「{location(sourceGroup())}」。
        </Explain>
      </If>
      <Text style={{ margin: 10, color: token("secondary-foreground"), fontSize: 14, lineHeight: 24, userSelect: "text" }}>
        {s.body.slice(0, 5000) + (s.body.length > 5000 ? "\n… 仅预览前 5000 字" : "")}
      </Text>
      <Separator />
      <If when={s.project === sourceGroup()}>
        <ListItem
          icon="paperclip"
          label={used() ? "从消息中取消引用" : "在当前消息中引用"}
          onPress={() => {
            if (toggleSource(s)) {
              close();
              setTab("chats");
            }
          }}
        />
      </If>
      <If when={s.kind === "link"}>
        <ListItem icon="external-link" label="打开网址" onPress={() => void browse(s.body).catch(fail)} />
      </If>
      <ListItem icon="copy" label="复制全文" onPress={() => void copy(s.body).catch(fail)} />
      <If when={s.kind === "note" || s.kind === "link"}>
        <ListItem
          label="编辑来源"
          icon="pencil"
          onPress={() => {
            kind.set(s.kind);
            attachNew.set(false);
            show("note");
          }}
        />
      </If>
      <If when={confirm()}>
        <Explain>删除后，所有草稿都将取消引用这份资料。已发送的消息不受影响。</Explain>
      </If>
      <ListItem
        icon="x"
        label={confirm() ? "确认删除这份本地资料" : "删除来源"}
        danger
        onPress={() => (confirm() ? removeSource(s.id) : confirm.set(true))}
      />
    </View>
  );
}
