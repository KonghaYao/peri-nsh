import { Text, View, type JSX, token } from "nsh";
import { Input } from "nsh/base";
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
