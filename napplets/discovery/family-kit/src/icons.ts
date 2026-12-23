export const iconPaths = {
  share: "M12 15V3m-4 4 4-4 4 4M7 10H4v11h16V10h-3",
  back: "m14 5-7 7 7 7",
  close: "M6 6l12 12M6 18 18 6",
  link: "m10 14 4-4m-6 2-2 2a3 3 0 0 0 4 4l3-3m-2-6 3-3a3 3 0 0 1 4 4l-2 2",
  plus: "M12 5v14M5 12h14",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  play: "M6 3v18l14-9Z",
  pause: "M8 4v16M16 4v16",
} as const;

export type IconName = keyof typeof iconPaths;

export function iconMarkup(name: IconName): string {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${iconPaths[name]}"/></svg>`;
}
