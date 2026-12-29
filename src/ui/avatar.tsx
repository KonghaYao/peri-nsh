import { Image, signal, Text, token, View } from "nsh";
import type { AvatarId } from "../domain";
import { centered } from "./controls";
import sheet from "./avatars.webp";

export const defaultAvatar: AvatarId = "robin";

// The four illustrations share one bundled 2 × 2 sheet. The circular viewport
// clips a single tile at the requested size, including on high-density screens.
const tiles = { robin: [0, 0], cat: [1, 0], olive: [0, 1], sail: [1, 1] } as const;

export function Avatar(p: { avatar: AvatarId; name: string; size: number }) {
  const failed = signal(false);
  const tile = () => p.avatar === "initial" || failed() ? undefined : tiles[p.avatar];
  return (
    <View accessibilityElementsHidden style={{ ...centered, width: p.size, height: p.size, flexShrink: 0,
      borderRadius: p.size / 2, overflow: "hidden", pointerEvents: "none",
      backgroundColor: tile() ? token("muted") : token("avatar-surface") }}>
      <If when={tile()} else={
        <Text style={{ color: token("avatar-foreground"), fontSize: Math.round(p.size * 0.43) }}>
          {Array.from(p.name.trim() || "本")[0].toUpperCase()}
        </Text>
      }>
        {(cell) => (
          <Image src={sheet} fadeDuration={0} onError={() => failed.set(true)}
            style={{ position: "absolute", width: p.size * 2, height: p.size * 2,
              left: -cell()[0] * p.size, top: -cell()[1] * p.size }} />
        )}
      </If>
    </View>
  );
}
