import { Text, token, type Align, type Placement, type ViewStyle } from "nsh";
import { BaseTooltip, type OpenChangeReason } from "./base";

export interface TooltipProps {
  label: string;
  open?: boolean | null;
  placement?: Placement;
  align?: Align;
  offset?: number;
  margin?: number;
  delay?: number;
  disabled?: boolean;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  style?: ViewStyle;
}

export function Tooltip(p: TooltipProps) {
  return (
    <BaseTooltip
      open={p.open}
      placement={p.placement}
      align={p.align}
      offset={p.offset}
      margin={p.margin}
      delay={p.delay}
      disabled={p.disabled}
      onOpenChange={p.onOpenChange}
      onOpen={p.onOpen}
      onClose={p.onClose}
      style={{
        backgroundColor: token("foreground"),
        borderRadius: 7,
        paddingHorizontal: 9,
        paddingVertical: 6,
        ...p.style,
      }}
    >
      <Text style={{ color: token("background"), fontSize: 13 }}>{p.label}</Text>
    </BaseTooltip>
  );
}
