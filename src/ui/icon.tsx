import { Canvas, Path2D, token } from "nsh";
import { glyphs } from "./shared/glyphs";

export type Glyph = keyof typeof glyphs;
const toneTokens = {
  default: "foreground",
  muted: "muted-foreground",
  secondary: "secondary-foreground",
  primary: "primary",
  danger: "destructive",
  inverse: "primary-foreground",
} as const;
export type IconTone = keyof typeof toneTokens;

export function resolveTone(tone?: IconTone) {
  return token(toneTokens[tone ?? "default"]);
}

export function Icon(p: { name: Glyph; size?: number; tone?: IconTone; stroke?: number }) {
  const color = resolveTone(p.tone);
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
