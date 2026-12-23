import { View, token } from "nsh";

export function Separator() {
  return <View style={{ height: 1, backgroundColor: token("border"), marginVertical: 6, marginHorizontal: 9 }} />;
}
