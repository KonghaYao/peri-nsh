import { Image, View, token, type ViewStyle } from "nsh";
import mark from "./peri.png";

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

export const conversationWidth: ViewStyle = { ...maxWidth, maxWidth: 1160 };

export function Brand(p: { size: number }) {
  return (
    <View accessibilityElementsHidden style={{ width: p.size, height: p.size, flexShrink: 0,
      borderRadius: p.size * 0.26, overflow: "hidden", pointerEvents: "none" }}>
      <Image src={mark} fadeDuration={0} style={{ width: p.size, height: p.size }} />
    </View>
  );
}
