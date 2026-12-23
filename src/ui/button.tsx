import { Text, token, type JSX, type ViewStyle } from "nsh";
import { Button as BaseButton, Tooltip } from "nsh/base";
import { Icon, resolveTone, type Glyph, type IconTone } from "./icon";

export type ButtonVariant = "ghost" | "primary" | "danger" | "outline" | "accent" | "chip";
export type ButtonSize = "sm" | "md" | "lg";
export type ButtonShape = "rounded" | "pill";

const sizes: Record<ButtonSize, { height: number; fontSize: number; iconSize: number }> = {
  sm: { height: 30, fontSize: 13, iconSize: 15 },
  md: { height: 36, fontSize: 14, iconSize: 20 },
  lg: { height: 44, fontSize: 14, iconSize: 20 },
};
const centered: ViewStyle = { flexDirection: "row", alignItems: "center", justifyContent: "center" };
export const buttonHover = {
  solid: "cursor-pointer hover:opacity-90 active:opacity-80 focus-visible:opacity-90",
  tint: "cursor-pointer hover:bg-accent-hover active:bg-accent-active focus-visible:bg-accent-focus",
};

export function buttonTone(variant: ButtonVariant, tone?: IconTone): IconTone {
  return tone ?? (variant === "primary" || variant === "danger" ? "inverse" : variant === "accent" ? "primary" : "default");
}

export function buttonTooltip(text?: string) {
  return text ? (
    <Tooltip style={{ backgroundColor: token("foreground"), borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6 }}>
      <Text style={{ color: token("background"), fontSize: 13 }}>{text}</Text>
    </Tooltip>
  ) : undefined;
}

function sizeOf(p: ButtonProps): ButtonSize {
  return p.size ?? (p.variant === "primary" || p.variant === "danger" ? "lg" : "md");
}

function heightOf(p: ButtonProps) {
  return p.height ?? (p.variant === "chip" ? 32 : sizes[sizeOf(p)].height);
}

function fontSizeOf(p: ButtonProps) {
  return p.textSize ?? (p.variant === "chip" ? 13 : sizes[sizeOf(p)].fontSize);
}

function iconSizeOf(p: ButtonProps) {
  return p.iconSize ?? (p.variant === "chip" ? 16 : sizes[sizeOf(p)].iconSize);
}

export interface ButtonProps {
  label?: string;
  icon?: Glyph;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  tone?: IconTone;
  iconSize?: number;
  textSize?: number;
  stroke?: number;
  paddingX?: number;
  height?: number;
  selected?: boolean;
  disabled?: boolean;
  tooltip?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  style?: ViewStyle;
  children?: JSX.Element;
}

export function Button(p: ButtonProps) {
  return (
    <BaseButton
      accessibilityLabel={p.accessibilityLabel ?? p.label}
      disabled={p.disabled}
      selected={p.selected}
      tooltip={buttonTooltip(p.tooltip)}
      class={p.disabled ? ""
        : p.variant === "primary" || p.variant === "danger" ? buttonHover.solid : buttonHover.tint}
      onPress={p.onPress}
      style={{
        ...centered,
        gap: 7,
        borderRadius: p.shape === "pill" ? heightOf(p) / 2 : 10,
        height: heightOf(p),
        width: p.label || !p.icon ? "auto" : 36,
        paddingHorizontal: p.paddingX ?? (p.label ? 10 : 0),
        ...(p.variant === "chip" ? { maxWidth: 228 } : {}),
        ...(p.variant === "primary" ? { backgroundColor: token("primary") }
          : p.variant === "danger" ? { backgroundColor: token("destructive") }
            : p.variant === "outline" ? {
              backgroundColor: p.selected ? token("muted") : token("background"),
              borderWidth: 1,
              borderColor: token("border"),
            }
              : p.variant === "accent" ? { backgroundColor: token("accent") }
                : p.variant === "chip" ? {
                  borderWidth: 1,
                  borderColor: p.selected ? token("primary") : token("border"),
                  backgroundColor: p.selected ? token("accent") : token("muted"),
                }
                  : p.selected ? { backgroundColor: token("accent") } : {}),
        opacity: p.disabled ? 0.5 : 1,
        ...p.style,
      }}
    >
      <If when={p.icon}>
        {(icon) => (
          <Icon
            name={icon()}
            size={iconSizeOf(p)}
            tone={buttonTone(p.variant ?? "ghost", p.tone)}
            stroke={p.stroke}
          />
        )}
      </If>
      <If when={p.label}>
        <Text style={{
          fontSize: fontSizeOf(p),
          color: resolveTone(buttonTone(p.variant ?? "ghost", p.tone)),
          numberOfLines: 1,
          flexShrink: 1,
        }}>
          {p.label}
        </Text>
      </If>
      {p.children}
    </BaseButton>
  );
}
