import { contrast } from "./palette.ts";
import type { RGB } from "./theme.ts";

// Keep the entire probe inside this function so page.evaluate can serialise it.
export function accentFills(scope?: Element | string): string[] {
  const container = typeof scope === "string" ? document.querySelector(scope) : scope ?? document;
  if (!container) throw new Error(`Cannot find accent scope: ${scope}`);

  // Resolve the custom property where the controls live. The kit sample page
  // contains both appearances at once, each with a different accent.
  const probe = document.createElement("span");
  probe.style.background = "var(--accent)";
  (container instanceof Element ? container : document.body).append(probe);
  const accent = getComputedStyle(probe).backgroundColor;
  probe.remove();

  const controls = container.querySelectorAll(
    'button, a[href], [role="button"], input[type="button"], input[type="submit"], summary',
  );
  const labels: string[] = [];
  for (const control of controls) {
    if (!control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const { width, height } = control.getBoundingClientRect();
    if (!width || !height || getComputedStyle(control).backgroundColor !== accent) continue;
    const label = control.getAttribute("aria-label") || control.textContent || "";
    labels.push(label.trim().slice(0, 60));
  }
  return labels;
}

function parseComputed(value: string): { rgb: RGB; alpha: number } {
  const match = /^(color\(srgb\s+|rgba?\()([^)]*)\)$/.exec(value.trim());
  if (!match) throw new Error(`Unsupported computed colour: ${value}`);
  const parts = match[2]!.trim().split(/[\s,/]+/);
  const scale = match[1]!.startsWith("color") ? 255 : 1;
  const values = parts.map((part, i) => {
    if (part.endsWith("%")) return Number(part.slice(0, -1)) / 100 * (i === 3 ? 1 : 255);
    return Number(part) * (i === 3 ? 1 : scale);
  });
  if (parts.length < 3 || parts.length > 4 || !values.every(Number.isFinite)) {
    throw new Error(`Invalid computed colour: ${value}`);
  }
  return { rgb: [values[0]!, values[1]!, values[2]!], alpha: values[3] ?? 1 };
}

export function contrastOf(a: string, b: string): number {
  const { rgb, alpha } = parseComputed(a);
  const background = parseComputed(b);
  if (background.alpha !== 1) throw new Error("Contrast requires an opaque background");
  const channel = (i: 0 | 1 | 2) => rgb[i] * alpha + background.rgb[i] * (1 - alpha);
  return contrast([channel(0), channel(1), channel(2)], background.rgb);
}
