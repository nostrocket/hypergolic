export type ProximitySupport = 'available' | 'older-android' | 'no-radio';

export function proximitySupport(platform:string, version:number|string, hasBluetoothLE:()=>boolean):ProximitySupport {
  if (platform === 'ios') return 'available';
  if (platform !== 'android') return 'no-radio';
  if (Number(version) < 31) return 'older-android';
  return hasBluetoothLE() ? 'available' : 'no-radio';
}
