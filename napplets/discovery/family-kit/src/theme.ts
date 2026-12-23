/** Gamma-encoded sRGB channels in the range 0–255. */
export type RGB = readonly [number, number, number];
export type FamilyTheme = {
  colors: { background?: string; text?: string; primary?: string };
};

function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance([r, g, b]: RGB): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function onAccentFor(rgb: RGB): "#000000" | "#ffffff" {
  return relativeLuminance(rgb) > 0.179 ? "#000000" : "#ffffff";
}

// Canvas converts the browser's CSS colour spaces to sRGB, including oklch.
// Paint the page first so translucent actions get the right foreground.
function resolveAccent(root: HTMLElement, primary: string): RGB | undefined {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = getComputedStyle(root).backgroundColor;
  ctx.fillRect(0, 0, 1, 1);
  // An unresolvable fillStyle assignment silently keeps its previous value.
  ctx.fillStyle = "#000000";
  ctx.fillStyle = primary;
  const resolved = ctx.fillStyle;
  ctx.fillStyle = "#ffffff";
  ctx.fillStyle = primary;
  if (ctx.fillStyle !== resolved) return;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  return [data[0]!, data[1]!, data[2]!];
}

export function applyTheme(theme: FamilyTheme, root = document.documentElement): void {
  for (const [key, token] of [
    ["background", "--bg"],
    ["text", "--ink"],
    ["primary", "--accent"],
  ] as const) {
    const value = theme.colors?.[key];
    if (typeof value !== "string" || !CSS.supports("color", value)) continue;
    root.style.setProperty(token, value);
    if (key === "background") {
      // A shell can supply just a background. Use matching family defaults
      // for the other tokens even when the device appearance is opposite.
      const rgb = resolveAccent(root, getComputedStyle(root).backgroundColor);
      if (rgb) {
        const light = relativeLuminance(rgb) > 0.179;
        root.classList.toggle("appearance-light", light);
        root.classList.toggle("appearance-dark", !light);
      }
      if (!theme.colors.text) root.style.removeProperty("--ink");
      if (!theme.colors.primary) {
        root.style.removeProperty("--accent");
        root.style.removeProperty("--on-accent");
      }
    }
    if (key === "primary") {
      const rgb = resolveAccent(root, value);
      if (rgb) root.style.setProperty("--on-accent", onAccentFor(rgb));
      else root.style.removeProperty("--on-accent");
    }
  }
}
