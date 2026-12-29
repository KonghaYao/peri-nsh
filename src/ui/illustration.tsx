import { Image, View } from "nsh";
import sheet from "./moments.webp";

// Four transparent, 2:1 vignettes. Reserve the same space while the local
// sheet decodes so that text, focus and the composer stay put.
const cells = { notebook: [0, 0], birds: [1, 0], sail: [0, 1], letters: [1, 1] } as const;
export type Scene = keyof typeof cells;

export function Illustration(p: { scene: Scene; width: number }) {
  return (
    <View testID={"spot-" + p.scene} accessibilityElementsHidden
      style={{ width: p.width, height: p.width / 2, flexShrink: 0, overflow: "hidden", pointerEvents: "none" }}>
      <Image src={sheet} fadeDuration={0}
        style={{ position: "absolute", width: p.width * 2, height: p.width,
          left: -cells[p.scene][0] * p.width, top: -cells[p.scene][1] * p.width / 2 }} />
    </View>
  );
}
