import { effect, Scroll, Text, View, token, type JSX, type ScrollRef } from "nsh";
import { page, phone, returnToWorkspace } from "../../state/shell";
import { centered, hover, row } from "../../ui/controls";
import { entrance, transition } from "../../ui/motion";
import { IconButton } from "../../ui/index";

export function PageHeader(p: {
  title: string;
  backLabel?: string;
  onBack?: () => void;
  disabled?: boolean;
  children?: JSX.Element;
}) {
  const label = () => p.backLabel ?? "返回工作区";
  return (
    <View style={{ ...row, gap: 6, height: phone() ? 48 : 58, paddingHorizontal: phone() ? 8 : 20,
      borderBottomWidth: 1, borderColor: token("border") }}>
      <IconButton accessibilityLabel={label()} tooltip={label()} icon="chevron-left" iconSize={20}
        tone="default" size={phone() ? 44 : 36} disabled={p.disabled} onPress={p.onBack ?? returnToWorkspace} />
      <Text role="header" style={{ color: token("foreground"), fontSize: 16, flex: 1 }}>{p.title}</Text>
      {p.children}
    </View>
  );
}

export function PageTab(p: {
  label: string;
  short?: string;
  selected: boolean;
  disabled?: boolean;
  count?: number;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.selected }}
      disabled={p.disabled}
      onPress={p.onPress}
      class={p.disabled ? "" : hover}
      style={{
        ...centered, ...transition(), height: "100%", gap: 7, paddingHorizontal: 8, paddingBottom: 2,
        opacity: p.disabled ? 0.6 : 1,
      }}
    >
      <View style={{ ...transition("transform, opacity", 155), position: "absolute", height: 2, bottom: 0, left: 0, right: 0,
        backgroundColor: token("primary"), opacity: p.selected ? 1 : 0, transform: [{ scaleX: p.selected ? 1 : 0.5 }] }} />
      <Text style={{
        fontSize: 15,
        color: p.selected ? token("foreground") : token("secondary-foreground"),
      }}>{phone() && p.short ? p.short : p.label}</Text>
      <If when={p.count !== undefined}>
        <View style={{ ...centered, height: 20, minWidth: 20, borderRadius: 6, backgroundColor: token("accent"), paddingHorizontal: 5 }}>
          <Text style={{ fontSize: 12, color: token("secondary-foreground") }}>{p.count}</Text>
        </View>
      </If>
    </View>
  );
}

export function WorkspacePage(p: {
  testID: string;
  title: string;
  width?: number;
  action?: JSX.Element;
  tabs?: JSX.Element;
  footer?: JSX.Element;
  children: JSX.Element;
}) {
  const motion = entrance("page", page);
  let scroll: ScrollRef | undefined;
  effect(() => {
    page();
    scroll?.scrollTo({ y: 0, animated: false });
  });
  return (
    <View testID={p.testID} style={{ flex: 1, backgroundColor: token("background") }}>
      <PageHeader title={p.title}>{p.action}</PageHeader>
      <View style={{ flex: 1, paddingHorizontal: phone() ? 16 : 32, paddingTop: phone() ? 6 : 22 }}>
        <View style={{ flex: 1, alignSelf: "center", width: "100%", maxWidth: p.width ?? 784 }}>
          <If when={p.tabs}>
            {(tabs) => <View style={{ borderBottomWidth: 1, borderColor: token("border") }}>{tabs()}</View>}
          </If>
          <Scroll ref={(r) => { scroll = r; }} style={{ flex: 1, ...motion }}
            contentStyle={{ paddingTop: phone() ? 16 : 22, paddingBottom: 36 }}>
            {p.children}
          </Scroll>
          {p.footer}
        </View>
      </View>
    </View>
  );
}
