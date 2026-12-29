import { transition } from "./motion";
import { Text, View, token } from "nsh";
import { BaseButton } from "./base";
import { Icon, type Glyph } from "./icon";
import { hover, row } from "./controls";

export interface ListItemProps {
  label: string;
  detail?: string;
  icon?: Glyph;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export function ListItem(p: ListItemProps) {
  return (
    <BaseButton
      accessibilityLabel={p.label}
      disabled={p.disabled}
      selected={p.selected}
      class={p.disabled ? "" : hover}
      onPress={p.onPress}
      style={{
        ...transition(),
        ...row,
        borderRadius: 10,
        gap: 12,
        paddingHorizontal: 12,
        minHeight: 46,
        marginVertical: 1,
        paddingVertical: 10,
        opacity: p.disabled ? 0.55 : 1,
        ...(p.selected ? { backgroundColor: token("accent") } : {}),
      }}
    >
      <If when={p.icon}>{(name) => <Icon name={name()} tone={p.danger ? "danger" : "default"} size={19} />}</If>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ fontSize: 15, color: p.danger ? token("destructive") : token("foreground"), lineHeight: 21, numberOfLines: 2 }}>
          {p.label}
        </Text>
        <If when={p.detail}>
          <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), numberOfLines: 3 }}>{p.detail}</Text>
        </If>
      </View>
      <If when={p.selected}>
        <Icon name="check" tone="primary" size={17} />
      </If>
    </BaseButton>
  );
}
