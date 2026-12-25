import { Text, View, token } from "nsh";
import { Button } from "./button";
import { Icon, type Glyph } from "./icon";
import { Illustration, type Scene } from "./illustration";

export type EmptyProps = ({ icon: Glyph; scene?: never } | { scene: Scene; icon?: never }) & {
  title: string;
  detail: string;
  label?: string;
  onPress?: () => void;
};

export function Empty(p: EmptyProps) {
  return (
    <View class="gap-3 items-center justify-center p-6" style={{ minHeight: 180 }}>
      <If when={p.scene} else={<Icon name={p.icon!} tone="muted" size={30} stroke={1.45} />}>
        {(scene) => <Illustration scene={scene()} width={156} />}
      </If>
      <Text style={{ fontSize: 16, color: token("foreground") }}>{p.title}</Text>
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
