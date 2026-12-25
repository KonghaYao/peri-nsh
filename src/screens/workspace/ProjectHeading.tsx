import { Canvas, Text, View, token, windowSize } from "nsh";
import { phone } from "../../state/shell";
import { project } from "../../state/workspace";
import { chats } from "../../state/sessions";
import { row } from "../../ui/controls";
import { Illustration } from "../../ui/illustration";

// Keep the project identity clear without reserving space on a phone or
// loading a remote image. The contour is drawn once per mounted heading.
function Landscape() {
  const blue = token("link").slice(0, -2);
  return (
    <Canvas accessibilityElementsHidden style={{ width: 218, height: 92, pointerEvents: "none" }}
      draw={(c) => {
        c.fillStyle = blue + "12";
        c.beginPath();
        c.arc(143, 36, 22, 0, Math.PI * 2);
        c.fill();
        const ink = c.createLinearGradient(0, 0, 218, 0);
        ink.addColorStop(0, blue + "00");
        ink.addColorStop(0.38, blue + "45");
        ink.addColorStop(0.75, blue + "68");
        ink.addColorStop(1, blue + "00");
        c.strokeStyle = ink;
        c.lineWidth = 0.85;
        for (let i = 0; i < 20; i++) {
          c.beginPath();
          c.moveTo(0, 72 + i * 0.5);
          c.bezierCurveTo(46, 68 + i, 60, 14 + i * 3.4, 112, 52 + i * 1.3);
          c.bezierCurveTo(154, 81 - i * 2.6, 175, 10 + i * 3, 218, 47 + i * 1.6);
          c.stroke();
        }
      }} />
  );
}

export function ProjectHeading() {
  const description = () => project()?.instructions.trim().replace(/\s+/g, " ");
  return (
    <View style={{ ...row, gap: phone() ? 12 : 24, marginBottom: phone() ? 20 : 24 }}>
      <View style={{ flex: 1, gap: 8 }}>
        <Text role="header" style={{ color: token("foreground"), fontSize: phone() ? 25 : 32, fontWeight: 500, numberOfLines: 2 }}>
          {project()?.title}
        </Text>
        <Text style={{ color: token("muted-foreground"), fontSize: 15, lineHeight: 24, numberOfLines: 2 }}>
          {description() || "今天想一起完成什么？"}
        </Text>
      </View>
      <If when={!chats().length} else={
        <If when={windowSize().width >= 1024 && windowSize().height >= 700}>
          <Landscape />
        </If>
      }>
        <If when={windowSize().height >= 560}>
          <Illustration scene="birds" width={phone() ? 88 : windowSize().width < 1024 ? 124 : 176} />
        </If>
      </If>
    </View>
  );
}
