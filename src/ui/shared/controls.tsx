import { Canvas, Path2D, Text, View, token, type JSX, type Tokens, type ViewStyle } from "nsh";
import { Tooltip } from "nsh/base";
import { glyphs } from "./glyphs";
export type Glyph = keyof typeof glyphs;
// Shared semantic colors. Keep contrast, sizing and roles aligned with docs/standards/nsh.md.
export type ColorToken = Exclude<keyof Tokens, "radius" | "radius-sm" | "radius-lg" | "radius-editor" | "radius-full">;
function resolveColor(name?: ColorToken) {
  return token(name ?? "foreground");
}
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
export function Icon(p: { name: Glyph; size?: number; color?: ColorToken; stroke?: number }) {
  const color = resolveColor(p.color);
  return (
    <Canvas
      style={{ width: p.size ?? 20, height: p.size ?? 20, pointerEvents: "none" }}
      draw={(c, { width }) => {
        c.scale(width / 24, width / 24);
        c.lineCap = "round";
        c.lineJoin = "round";
        c.strokeStyle = color;
        c.lineWidth = p.stroke ?? 1.7;
        const path = new Path2D(glyphs[p.name]);
        if (p.name === "mark" || p.name === "square" || p.name === "bolt") {
          c.fillStyle = color;
          c.fill(path);
        } else c.stroke(path);
      }}
    />
  );
}
export function Btn(p: {
  name: string;
  click: () => void;
  icon?: Glyph;
  label?: string;
  size?: number;
  color?: ColorToken;
  width?: number;
  height?: number;
  style?: ViewStyle;
  children?: JSX.Element;
  active?: boolean;
  disabled?: boolean;
  tip?: boolean;
  font?: number;
  stroke?: number;
}) {
  const color = resolveColor(p.color);
  return (
    <View
      role="button"
      accessibilityLabel={p.name}
      tooltip={p.tip ? (
        <Tooltip style={{ backgroundColor: token("foreground"), borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6 }}>
          <Text style={{ color: token("background"), fontSize: 13 }}>{p.name}</Text>
        </Tooltip>
      ) : undefined}
      disabled={p.disabled}
      onPress={() => {
        if (!p.disabled) p.click();
      }}
      class={p.disabled ? "" : p.color === "primary-foreground"
        ? "cursor-pointer hover:opacity-90 active:opacity-80 focus-visible:opacity-90"
        : hover}
      style={{
        ...centered,
        gap: 7,
        borderRadius: 10,
        height: p.height ?? 36,
        width: p.width ?? (p.label || !p.icon ? "auto" : 36),
        paddingHorizontal: p.label ? 10 : 0,
        ...(p.active ? { backgroundColor: token("accent") } : {}),
        opacity: p.disabled ? 0.5 : 1,
        ...p.style,
      }}
    >
      <If when={p.icon}>{(i) => <Icon name={i()} size={p.size} color={p.color} stroke={p.stroke} />}</If>
      <If when={p.label}>
        <Text style={{ fontSize: p.font ?? 14, color, numberOfLines: 1, flexShrink: 1 }}>
          {p.label}
        </Text>
      </If>
      {p.children}
    </View>
  );
}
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

export function Chip(p: { label: string; icon?: Glyph; click: () => void; selected?: boolean }) {
  return (
    <Btn
      icon={p.icon}
      size={16}
      name={p.label}
      label={p.label}
      font={13}
      click={p.click}
      height={32}
      style={{
        borderWidth: 1,
        borderColor: p.selected ? token("primary") : token("border"),
        maxWidth: 228,
        backgroundColor: p.selected ? token("accent") : token("muted"),
      }}
    />
  );
}
export function Empty(p: { icon: Glyph; title: string; detail: string; label?: string; click?: () => void }) {
  return (
    <View class="gap-3 items-center justify-center p-6" style={{ minHeight: 180 }}>
      <Icon name={p.icon} color="muted-foreground" size={30} stroke={1.45} />
      <Text style={{ fontSize: 16, fontWeight: 500, color: token("foreground") }}>{p.title}</Text>
      <Text style={{ fontSize: 13, lineHeight: 22, color: token("secondary-foreground"), textAlign: "center" }}>{p.detail}</Text>
      <If when={p.label}>
        <Btn
          name={p.label!}
          label={p.label}
          click={() => p.click?.()}
          style={{ borderWidth: 1, borderColor: token("border") }}
        />
      </If>
    </View>
  );
}
