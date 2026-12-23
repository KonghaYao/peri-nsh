import { Canvas, Path2D, Text, View, token, type ViewStyle } from "nsh";
import { Button } from "../button";
import { Icon, type Glyph } from "../icon";

export const hover = "cursor-pointer hover:bg-accent-hover active:bg-accent-active focus-visible:bg-accent-focus";
// Shadows share the scrim token's black base so their exact alpha values stay in one place.
const shadow = (alpha: string) => token("scrim").slice(0, -2) + alpha;
export const shadows = {
  menu: () => `0px 6px 22px ${shadow("1A")}`,
  suggestions: () => `0px 4px 16px ${shadow("0D")}`,
  composer: () => `0px 4px 20px ${shadow("0A")}, 0px 1px 4px ${shadow("07")}`,
  floating: () => `0px 3px 8px ${shadow("10")}`,
  dialog: () => `0px 16px 60px ${shadow("24")}`,
};
export const row: ViewStyle = { flexDirection: "row", alignItems: "center" };
export const centered: ViewStyle = { ...row, justifyContent: "center" };
export const fill: ViewStyle = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };
export const maxWidth: ViewStyle = { width: "100%", maxWidth: 784, alignSelf: "center" };
// The two leaves share a stem; the mark works without a downloaded asset.
export function Brand(p: { size?: number }) {
  const badge = token("primary");
  const stem = token("background");
  const leaf = token("input");
  return (
    <View style={{ ...centered, width: p.size ?? 32, height: p.size ?? 32,
      borderRadius: (p.size ?? 32) * 0.32, backgroundColor: badge }}>
      <Canvas
        style={{width: p.size ?? 32, height: p.size ?? 32, pointerEvents: "none"}}
        draw={(c, { width }) => {
          c.scale(width / 32, width / 32);
          c.fillStyle = stem;
          c.fill(new Path2D("M9 24V14C9 9.6 12.4 7 16.4 7H24C24 12 21.6 16.5 16.1 16.5H12.6V21C12.6 22.7 11.4 24 9 24Z"));
          c.fillStyle = leaf;
          c.fill(new Path2D("M14.5 23.8C14.5 20.3 16.1 18.5 19 18.5H22.8C22.6 21.8 20.9 23.8 17.6 23.8Z"));
        }}
      />
    </View>
  );
}

export function Empty(p: { icon: Glyph; title: string; detail: string; label?: string; click?: () => void }) {
  return (
    <View class="gap-3 items-center justify-center p-6" style={{ minHeight: 180 }}>
      <Icon name={p.icon} tone="muted" size={30} stroke={1.45} />
      <Text style={{ fontSize: 16, fontWeight: 500, color: token("foreground") }}>{p.title}</Text>
      <Text style={{ fontSize: 13, lineHeight: 22, color: token("secondary-foreground"), textAlign: "center" }}>{p.detail}</Text>
      <If when={p.label}>
        <Button
          accessibilityLabel={p.label}
          label={p.label}
          variant="outline"
          onPress={() => p.click?.()}
        />
      </If>
    </View>
  );
}
