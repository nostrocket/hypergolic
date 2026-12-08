/** Shared shell colors. Guest documents choose whether to use the theme service. */
export const darkPalette = {
  background: '#211E1D', surface: '#2B2826', raised: '#35312E',
  accessSupported: '#91B69D', accessRequiredUnavailable: '#E29B96', accessOptionalUnavailable: '#D9AD80',
  text: '#F7EFE6', muted: '#C7BFB7', accent: '#F5A04B', border: '#736D65',
  primary: '#F5A04B', onPrimary: '#18110B', onAccent: '#18110B',
  subtle: '#423C37', glass: 'rgba(43,40,38,0.94)', shade: 'rgba(20,18,17,0.76)',
} as const;

export type ShellPalette = { readonly [K in keyof typeof darkPalette]: string };

export const lightPalette: ShellPalette = {
  background: '#F5F2E9', surface: '#FFFCF5', raised: '#EAE7DD',
  accessSupported: '#416B51', accessRequiredUnavailable: '#994C49', accessOptionalUnavailable: '#895C32',
  text: '#252C29', muted: '#515C55', accent: '#AA4708', border: '#8A938A',
  primary: '#AA4708', onPrimary: '#FFFFFF', onAccent: '#FFFFFF',
  subtle: '#DFE3DA', glass: 'rgba(255,252,245,0.96)', shade: 'rgba(28,34,29,0.44)',
};

export function shellPalette(scheme: string | null | undefined): ShellPalette {
  return scheme === 'light' ? lightPalette : darkPalette;
}

/** The morning wallpaper needs stronger secondary text than opaque white surfaces. */
const morningHomePalette: ShellPalette = { ...lightPalette, muted: '#34423A', accent: '#743006' };
export function homePalette(scheme: string | null | undefined): ShellPalette {
  return scheme === 'light' ? morningHomePalette : darkPalette;
}
