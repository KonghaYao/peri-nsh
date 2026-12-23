import { Text, View, token } from "nsh";
import { Input } from "./input";

export interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  masked?: boolean;
  autoFocus?: boolean;
  onSubmit?: () => void;
  description?: string;
  error?: string;
}

export function Field(p: FieldProps) {
  return (
    <View style={{ marginHorizontal: 8, gap: 6, marginVertical: 5 }}>
      <Text style={{ color: token("secondary-foreground"), fontSize: 13 }}>{p.label}</Text>
      <Input
        accessibilityLabel={p.label}
        value={p.value}
        placeholder={p.placeholder}
        onChange={p.onChange}
        autoFocus={p.autoFocus}
        autoCorrect={false}
        masked={p.masked}
        onSubmit={() => p.onSubmit?.()}
        multiline={p.multiline}
      />
      <If when={p.error} else={
        <If when={p.description}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12, lineHeight: 18 }}>{p.description}</Text>
        </If>
      }>
        <Text style={{ color: token("destructive"), fontSize: 12, lineHeight: 18 }}>{p.error}</Text>
      </If>
    </View>
  );
}
