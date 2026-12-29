import {
  cleanup, createAnimatedValue, effect, reduceMotion, untracked, View,
  type JSX, type ViewRef, type ViewStyle,
} from "nsh";
import { Icon } from "./icon";

export const easeOut: [number, number, number, number] = [0.2, 0.75, 0.22, 1];

export function transition(property = "background-color, border-color, opacity", duration = 110): ViewStyle {
  return reduceMotion() ? {} : {
    transitionProperty: property,
    transitionDuration: duration,
    transitionTimingFunction: "ease-out",
  };
}

const entrances = {
  page: { duration: 190, offset: 6, opacity: 0.32 },
  tab: { duration: 145, offset: 4, opacity: 0.42 },
  popup: { duration: 155, offset: 6, opacity: 0.24 },
  detail: { duration: 140, offset: -3, opacity: 0.35 },
} as const;

// One clock per surface, not per message. An interrupted entrance never defers
// a route change, input focus, hit testing or removal of the previous content.
export function entrance(kind: keyof typeof entrances, key?: () => string) {
  const { duration, offset, opacity } = entrances[kind];
  const value = createAnimatedValue(1);
  let last: string | undefined;
  effect(() => {
    const next = key ? key() : kind;
    const reduced = reduceMotion();
    if (reduced || !next) value.set(1);
    else if (last !== next) {
      value.set(0);
      void value.timing(1, { duration, easing: easeOut });
    }
    last = next;
  });
  cleanup(() => { void value.stop(); });
  return {
    opacity: value.interpolate({ inputRange: [0, 1], outputRange: [opacity, 1] }),
    transform: [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [offset, 0] }) }],
  };
}

export function Reveal(p: { children: JSX.Element; gap?: number; popup?: boolean; immediate?: boolean }) {
  const motion = p.immediate ? {} : entrance(p.popup ? "popup" : "detail");
  return <View style={{ ...motion, gap: p.gap }}>{p.children}</View>;
}

export function DisclosureArrow(p: { open: boolean; size: number }) {
  return (
    <View style={{ ...transition("transform", 145), transform: [{ rotate: p.open ? "90deg" : "0deg" }] }}>
      <Icon name="chevron-right" tone="muted" size={p.size} />
    </View>
  );
}

// Limit layout motion to an explicit user action. Streaming tokens and list
// recycling must never schedule layout animation for the entire screen.
export function expandLayout(view: ViewRef | undefined) {
  if (view && !untracked(reduceMotion)) view.animateLayout({ type: "easeOut", duration: 165 });
}
