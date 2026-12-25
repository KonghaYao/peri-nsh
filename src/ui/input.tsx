import { transition } from "./motion";
import { token, type InputRef, type InputStyle, type PasteEvent, type Size, type SubmitBehavior } from "nsh";
import { BaseInput } from "./base";

export type InputVariant = "field" | "editor" | "inline";

export interface InputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  masked?: boolean;
  autoFocus?: boolean;
  autoCorrect?: boolean;
  submitBehavior?: SubmitBehavior;
  onSubmit?: () => void;
  onPaste?: (e: PasteEvent) => void;
  pasteMaxSize?: number;
  onCompositionChange?: (composing: boolean) => void;
  onContentSizeChange?: (size: Size) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  ref?: InputRef | ((ref: InputRef) => void);
  accessibilityLabel?: string;
  variant?: InputVariant;
  style?: InputStyle;
}

export function Input(p: InputProps) {
  return (
    <BaseInput
      ref={p.ref}
      accessibilityLabel={p.accessibilityLabel}
      value={p.value}
      placeholder={p.placeholder}
      onChange={(e) => p.onChange(e.value)}
      autoFocus={p.autoFocus}
      autoCorrect={p.autoCorrect}
      masked={p.masked}
      multiline={p.multiline}
      onSubmit={p.onSubmit}
      submitBehavior={p.submitBehavior}
      pasteMaxSize={p.pasteMaxSize}
      onPaste={p.onPaste}
      onCompositionChange={p.onCompositionChange ? (e) => p.onCompositionChange!(e.composing) : undefined}
      onContentSizeChange={p.onContentSizeChange ? (e) => p.onContentSizeChange!(e.size) : undefined}
      onFocus={p.onFocus}
      onBlur={p.onBlur}
      class={p.variant === undefined || p.variant === "field" ? "focus:border-foreground" : undefined}
      style={p.variant === "editor"
        ? {
          color: token("foreground"),
          fontSize: 16,
          lineHeight: 25,
          padding: 0,
          textAlignVertical: "top",
          placeholderColor: token("muted-foreground"),
          ...p.style,
        }
        : p.variant === "inline"
          ? {
            color: token("foreground"),
            fontSize: 14,
            padding: 4,
            ...p.style,
          }
          : {
            color: token("foreground"),
            fontSize: 15,
            ...transition("border-color"),
            borderWidth: 1,
            borderColor: token("input"),
            borderRadius: 12,
            backgroundColor: token("muted"),
            paddingHorizontal: 12,
            paddingVertical: 10,
            placeholderColor: token("muted-foreground"),
            height: p.multiline ? 126 : 46,
            textAlignVertical: p.multiline ? "top" : "center",
            ...p.style,
          }}
    />
  );
}
