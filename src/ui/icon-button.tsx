import { transition } from "./motion";
import { token, type ViewStyle } from "nsh";
import { BaseButton } from "./base";
import { Icon, type Glyph, type IconTone } from "./icon";
import { buttonHover, buttonTone, buttonTooltip } from "./button";

export type IconButtonVariant = "ghost" | "primary" | "outline";
export type IconButtonShape = "rounded" | "pill";

export interface IconButtonProps {
  accessibilityLabel: string;
  icon: Glyph;
  variant?: IconButtonVariant;
  shape?: IconButtonShape;
  tone?: IconTone;
  size?: number;
  iconSize?: number;
  stroke?: number;
  selected?: boolean;
  disabled?: boolean;
  tooltip?: string;
  onPress: () => void;
  style?: ViewStyle;
}

export function IconButton(p: IconButtonProps) {
  const centered: ViewStyle = { flexDirection: "row", alignItems: "center", justifyContent: "center" };
  return (
    <BaseButton
      accessibilityLabel={p.accessibilityLabel}
      disabled={p.disabled}
      selected={p.selected}
      tooltip={buttonTooltip(p.tooltip)}
      class={p.disabled ? "" : p.variant === "primary" ? buttonHover.solid : buttonHover.tint}
      onPress={p.onPress}
      style={{
        ...transition(),
        ...centered,
        gap: 7,
        borderRadius: p.shape === "pill" ? (p.size ?? 36) / 2 : 10,
        width: p.size ?? 36,
        height: p.size ?? 36,
        paddingHorizontal: 0,
        ...(p.variant === "primary" ? { backgroundColor: token("primary") }
          : p.variant === "outline" ? {
            backgroundColor: p.selected ? token("muted") : token("background"),
            borderWidth: 1,
            borderColor: token("border"),
          }
            : p.selected ? { backgroundColor: token("accent") } : {}),
        opacity: p.disabled ? 0.5 : 1,
        ...p.style,
      }}
    >
      <Icon name={p.icon} size={p.iconSize} tone={buttonTone(p.variant ?? "ghost", p.tone)} stroke={p.stroke} />
    </BaseButton>
  );
}
