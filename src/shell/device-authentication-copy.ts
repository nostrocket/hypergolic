type Device = Readonly<{OS: string; Version: string | number}>;

/** Says what would make device authentication available, or that this Android version cannot offer it. */
export function deviceAuthenticationAdvice(device: Device, action: string): string {
  if (device.OS === 'android' && Number(device.Version) < 30) {
    return `This phone needs Android 11 or later to ${action}. Setting a screen lock will not change that.`;
  }
  return `Set a screen lock or passcode in your device settings to ${action}.`;
}
