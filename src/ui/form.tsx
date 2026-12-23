import { Text, type JSX, token } from "nsh";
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
