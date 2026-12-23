import { Scroll, Text, View, windowSize, token, type JSX } from "nsh";
import { BaseDialog, type DialogChangeReason } from "./base";
import { IconButton } from "./icon-button";
import { row, shadows } from "./shared/controls";

export interface DialogProps {
  open?: boolean;
  animation?: "slide" | "fade" | "none";
  role?: "dialog" | "alertdialog";
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  onOpenChange?: (event: { open: boolean; reason: DialogChangeReason }) => void;
  children?: JSX.Element;
  overlay?: JSX.Element;
}

export function Dialog(p: DialogProps) {
  return (
    <BaseDialog
      open={p.open ?? true}
      animation={p.animation ?? "none"}
      role={p.role ?? "dialog"}
      accessibilityLabel={p.accessibilityLabel}
      accessibilityDescription={p.accessibilityDescription}
      onOpenChange={p.onOpenChange}
      backdropStyle={{ backgroundColor: token("overlay") }}
      style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: windowSize().width < 560 ? 12 : 24 }}
    >
      <View style={{ width: "100%", alignItems: "center", justifyContent: "center" }}>
        {p.children}
      </View>
      {p.overlay}
    </BaseDialog>
  );
}

export interface DialogCardProps {
  title: string;
  width?: number;
  hidden?: boolean;
  onClose: () => void;
  children?: JSX.Element;
}

export function DialogCard(p: DialogCardProps) {
  return (
    <View
      accessibilityElementsHidden={p.hidden}
      style={{
        display: p.hidden ? "none" : undefined,
        width: "100%",
        maxWidth: p.width ?? 476,
        maxHeight: windowSize().height - 48,
        backgroundColor: token("card"),
        borderRadius: 23,
        padding: 12,
        boxShadow: shadows.dialog(),
      }}
    >
      <View style={{ ...row, height: 46, paddingLeft: 12, paddingRight: 3, marginBottom: 4 }}>
        <Text style={{ flex: 1, color: token("foreground"), fontSize: 19, fontWeight: 600 }}>{p.title}</Text>
        <IconButton accessibilityLabel="关闭" icon="x" onPress={p.onClose} iconSize={20} />
      </View>
      <Scroll style={{ flexShrink: 1 }} contentStyle={{ paddingBottom: 9 }}>
        {p.children}
      </Scroll>
    </View>
  );
}
