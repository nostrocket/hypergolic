import {requireNativeModule} from 'expo';
import {PermissionsAndroid, Platform} from 'react-native';

interface Carriers {
  qrImage(payload: string): Promise<string>;
  scanQr(): Promise<string>;
  readNfc(): Promise<string>;
  presentNfc(payload: string): Promise<void>;
  supportsNfc(): boolean;
  canPresentNfc(): boolean;
  cancel(): Promise<void>;
}

const native = () => requireNativeModule<Carriers>('HypergolicNearbyInvites');

export const nearbyInviteCarriers = {
  image: (uri: string) => native().qrImage(uri),
  async scan() {
    if (Platform.OS === 'android') {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      if (result !== PermissionsAndroid.RESULTS.GRANTED) throw Error('Camera permission required.');
    }
    return native().scanQr();
  },
  tap: () => native().readNfc(),
  present: (uri: string) => native().presentNfc(uri),
  canReadTag: () => native().supportsNfc(),
  canPresentTag: () => Platform.OS === 'android' && native().canPresentNfc(),
  cancel: () => native().cancel(),
};
