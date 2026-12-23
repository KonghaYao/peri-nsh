import { Text, View, token } from "nsh";
import { Button } from "./button";
import { Icon, type Glyph } from "./icon";

export interface EmptyProps {
  icon: Glyph;
  title: string;
  detail: string;
  label?: string;
  onPress?: () => void;
}

export function Empty(p: EmptyProps) {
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
          onPress={() => p.onPress?.()}
        />
      </If>
    </View>
  );
}
