import {requireNativeModule} from 'expo-modules-core';
import type {NativeShellUserPort} from '../../../src/identity/shell-user';

/** The isolated profile/list tracers simulate a connected public signer with no signing implementation. */
export function fixtureShellUser() {
  const native = requireNativeModule<NativeShellUserPort>('HypergolicNappletHost');
  let bound: {user:string;epoch:number} | undefined;
  return {
    async synchronize(user:string,epoch:number) {
      await native.synchronizeShellUser(user,epoch,true);
      bound = {user,epoch};
    },
    publicKey(user:string,epoch:number) {
      if (bound?.user !== user || bound.epoch !== epoch) throw Error('Fixture identity retired');
      return user;
    },
  };
}
