import { onAccentFor, relativeLuminance, type RGB } from "./theme.ts";

type Base = Record<"bg" | "ink" | "accent" | "on-accent", string>;
type ShellPalette = Omit<Base, "on-accent">;

export const appearances = {
  dark: { bg: "#211e1d", ink: "#f7efe6", accent: "#f5a04b", "on-accent": "#121c18" },
  light: { bg: "#f5f2e9", ink: "#252c29", accent: "#aa4708", "on-accent": "#fffdf6" },
} satisfies Record<"dark" | "light", Base>;

export const shellThemes = {
  "shell-dark": { bg: "#080f17", ink: "#eef3f7", accent: "#f5a04b" },
  "shell-light": { bg: "#ffffff", ink: "#17202a", accent: "#aa4708" },
} satisfies Record<"shell-dark" | "shell-light", ShellPalette>;

export const mixes = {
  muted: ["ink", 70],
  line: ["ink", 25],
  "field-line": ["ink", 60],
  surface: ["ink", 6],
  edge: ["ink", 11],
  tint: ["accent", 18],
} as const;

type TokenName = keyof Base | keyof typeof mixes;

function hex(value: string): RGB {
  if (!/^#[\da-f]{6}$/i.test(value)) throw new Error(`Expected a six-digit colour: ${value}`);
  const packed = parseInt(value.slice(1), 16);
  return [packed >> 16, (packed >> 8) & 255, packed & 255];
}

export function tokenColours(base: ShellPalette & Partial<Base>): Record<TokenName, RGB> {
  const bg = hex(base.bg);
  const ink = hex(base.ink);
  const accent = hex(base.accent);
  // CSS color-mix(in srgb, ...) interpolates before rounding to display pixels.
  const derived = {} as Record<keyof typeof mixes, RGB>;
  for (const name of Object.keys(mixes) as (keyof typeof mixes)[]) {
    const [source, percentage] = mixes[name];
    const foreground = source === "ink" ? ink : accent;
    const channel = (i: 0 | 1 | 2) => bg[i] + (foreground[i] - bg[i]) * percentage / 100;
    derived[name] = [channel(0), channel(1), channel(2)];
  }
  return { bg, ink, accent, "on-accent": hex(base["on-accent"] ?? onAccentFor(accent)), ...derived };
}

export function contrast(a: RGB, b: RGB): number {
  const left = relativeLuminance(a);
  const right = relativeLuminance(b);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}
