import {CryptoDigestAlgorithm, digest, getRandomBytes} from 'expo-crypto';
import {hex} from '@scure/base';
import * as SQLite from 'expo-sqlite';
import {ownedPublicArtifacts} from './peer-content-own.ts';
import {neighborLink} from './native.ts';
import {createPeerContent} from './peer-content-client.ts';

const content=createPeerContent(neighborLink.control,()=>hex.encode(getRandomBytes(16)),async bytes=>
  hex.encode(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256,bytes))), ownedPublicArtifacts(SQLite));
export const {fetchBlob, fetchEvents, fetchUpdateFile, uploadBlob, receivePeerContent, closePeerContent}=content;
