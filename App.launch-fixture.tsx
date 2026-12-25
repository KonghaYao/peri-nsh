// Keep this test entry beside App.tsx so NSH can bundle the same local assets.
import { mount, signal, Text, UrlScheme, View } from "nsh";
import { Window } from "nsh/desktop";
import { Workbench } from "./src/screens/shell/Workbench";

UrlScheme.setUrl("http://127.0.0.1:49168/?token=launch-token", { history: "replace" });

function AddressProbe() {
  const address = signal("");
  return (
    <View>
      <View onPress={() => address.set(UrlScheme.url() || "")}>
        <Text>读取地址</Text>
      </View>
      <Text>{address()}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Peri" defaultSize={{ width: 1365, height: 900 }}>
    <View style={{ flex: 1 }}>
      <Workbench />
      <AddressProbe />
    </View>
  </Window>
));
