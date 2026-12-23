import { Text, View, type JSX, token } from "nsh";
import { Input } from "nsh/base";
import { Btn, Icon, hover, row, type Glyph } from "./controls";
export function Action(p: {
  label: string;
  detail?: string;
  on: () => void;
  icon?: Glyph;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      class={p.disabled ? "" : hover}
      disabled={p.disabled}
      onPress={() => {
        if (!p.disabled) p.on();
      }}
      style={{
        ...row,
        borderRadius: 10,
        gap: 12,
        paddingHorizontal: 12,
        minHeight: 46,
        marginVertical: 1,
        paddingVertical: 10,
        opacity: p.disabled ? 0.55 : 1,
        ...(p.selected ? { backgroundColor: token("accent") } : {}),
      }}
    >
      <If when={p.icon}>{(name) => <Icon name={name()} color={p.danger ? "destructive" : "foreground"} size={19} />}</If>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ fontSize: 15, color: p.danger ? token("destructive") : token("foreground"), lineHeight: 21, numberOfLines: 2 }}>
          {p.label}
        </Text>
        <If when={p.detail}>
          <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), numberOfLines: 3 }}>{p.detail}</Text>
        </If>
      </View>
      <If when={p.selected}>
        <Icon name="check" color="primary" size={17} />
      </If>
    </View>
  );
}
export function Field(p: {
  label: string;
  value: string;
  set: (s: string) => void;
  placeholder?: string;
  multiline?: boolean;
  masked?: boolean;
  autoFocus?: boolean;
  submit?: () => void;
}) {
  return (
    <View style={{ marginHorizontal: 8, gap: 6, marginVertical: 5 }}>
      <Text style={{ color: token("secondary-foreground"), fontSize: 13 }}>{p.label}</Text>
      <Input
        accessibilityLabel={p.label}
        value={p.value}
        placeholder={p.placeholder}
        onChange={(e) => p.set(e.value)}
        autoFocus={p.autoFocus}
        autoCorrect={false}
        masked={p.masked}
        onSubmit={() => p.submit?.()}
        multiline={p.multiline}
        class="focus:border-foreground"
        style={{
          color: token("foreground"),
          fontSize: 15,
          borderWidth: 1,
          borderColor: token("input"),
          borderRadius: 12,
          backgroundColor: token("muted"),
          paddingHorizontal: 12,
          paddingVertical: 10,
          placeholderColor: token("muted-foreground"),
          height: p.multiline ? 126 : 46,
          textAlignVertical: p.multiline ? "top" : "center",
        }}
      />
    </View>
  );
}
export function Primary(p: { label: string; on: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <Btn
      name={p.label}
      label={p.label}
      click={p.on}
      disabled={p.disabled}
      height={44}
      color="primary-foreground"
      style={{
        marginHorizontal: 8,
        marginTop: 10,
        borderRadius: 10,
        backgroundColor: p.danger ? token("destructive") : token("primary"),
      }}
    />
  );
}
export function Section(p: { title: string }) {
  return (
    <Text
      style={{ fontSize: 12, fontWeight: 500, color: token("muted-foreground"), paddingLeft: 12, marginTop: 15, marginBottom: 5 }}
    >
      {p.title}
    </Text>
  );
}
export function Explain(p: { children: JSX.Element }) {
  return (
    <Text style={{ fontSize: 13, lineHeight: 22, color: token("secondary-foreground"), marginVertical: 7, marginHorizontal: 10 }}>
      {p.children}
    </Text>
  );
}
export function Rule() {
  return <View style={{ height: 1, backgroundColor: token("border"), marginVertical: 6, marginHorizontal: 9 }} />;
}
