/** Says what would make device authentication available. Every supported system version can offer it. */
export function deviceAuthenticationAdvice(action: string): string {
  return `Set a screen lock or passcode in your device settings to ${action}.`;
}
