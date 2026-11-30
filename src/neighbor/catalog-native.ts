import {requireNativeModule} from 'expo';
import type {NativePublishedBodyPort} from '../napplets/native-published-body.ts';
import {neighborLink} from './native.ts';
import {readUpdateBody} from './update-body.ts';
import * as SQLite from 'expo-sqlite';
import {CryptoDigestAlgorithm,digest,digestStringAsync,getRandomBytes} from 'expo-crypto';
import {Platform} from 'react-native';
import {openCatalogStorage} from './catalog-storage.ts';
import {createNeighborCatalog, type NeighborCatalog} from './catalog.ts';

let opening:Promise<NeighborCatalog>|undefined;
const random=()=>Array.from(getRandomBytes(32),v=>v.toString(16).padStart(2,'0')).join('');
export function getNeighborCatalog():Promise<NeighborCatalog> {
  if (!opening) {
    opening=openCatalogStorage(SQLite,Platform.OS==='ios'?'ios':'android',random,neighborLink.proximity()==='available')
      .then(store=>createNeighborCatalog(store, input=>digestStringAsync(CryptoDigestAlgorithm.SHA256,input),random,[], async bytes=>
        Array.from(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256,bytes)),v=>v.toString(16).padStart(2,'0')).join(''),readUpdateBody(SQLite,()=>requireNativeModule<NativePublishedBodyPort>('HypergolicNappletHost'))))
      .catch(error=>{opening=undefined;throw error;});
  }
  return opening;
}
