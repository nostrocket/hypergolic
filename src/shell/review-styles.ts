import { StyleSheet } from 'react-native';
import type { ShellFonts, ShellPalette } from './theme';

/** Shell-owned review surfaces share a silhouette, reading order and decision controls. */
export function reviewStyles(colors: ShellPalette, fonts: ShellFonts) {
  const control = {
    alignItems: 'center', justifyContent: 'center', minHeight: 50,
    paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12,
  } as const;
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.shade, justifyContent: 'flex-end' },
    sheet: {
      maxHeight: '92%', backgroundColor: colors.surface, overflow: 'hidden',
      borderTopLeftRadius: 24, borderTopRightRadius: 24, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
    },
    title: { fontFamily: fonts.strong, color: colors.text, fontSize: 28 },
    label: { fontFamily: fonts.medium, color: colors.muted, fontSize: 15 },
    text: { fontFamily: fonts.body, color: colors.text, fontSize: 16, lineHeight: 24 },
    mono: { fontFamily: fonts.mono, color: colors.text, fontSize: 13, lineHeight: 20 },
    summary: { backgroundColor: colors.raised, borderRadius: 16, padding: 16, gap: 6 },
    actions: { paddingTop: 12, paddingHorizontal: 20, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle, gap: 8 },
    primary: { ...control, backgroundColor: colors.primary },
    primaryText: { fontFamily: fonts.strong, color: colors.onPrimary, fontSize: 16, textAlign: 'center' },
    secondary: { ...control, borderColor: colors.border, borderWidth: 1 },
    secondaryText: { fontFamily: fonts.strong, color: colors.text, fontSize: 16, textAlign: 'center' },
  });
}
