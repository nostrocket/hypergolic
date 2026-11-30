import * as SQLite from 'expo-sqlite';
import {CryptoDigestAlgorithm,digestStringAsync,getRandomBytes} from 'expo-crypto';
import {Platform} from 'react-native';
import {openCatalogStorage} from './catalog-storage.ts';
import {createNeighborCatalog, type NeighborCatalog} from './catalog.ts';

let opening:Promise<NeighborCatalog>|undefined;
const random=()=>Array.from(getRandomBytes(32),v=>v.toString(16).padStart(2,'0')).join('');
export function getNeighborCatalog():Promise<NeighborCatalog> {
  if (!opening) {
    opening=openCatalogStorage(SQLite,Platform.OS==='ios'?'ios':'android',random)
      .then(store=>createNeighborCatalog(store, input=>digestStringAsync(CryptoDigestAlgorithm.SHA256,input),random))
      .catch(error=>{opening=undefined;throw error;});
  }
  return opening;
}
