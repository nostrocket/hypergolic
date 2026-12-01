import {requireNativeModule} from 'expo';
import {Platform} from 'react-native';
import {proximitySupport} from './proximity.ts';

export interface NeighborLinkState {
  phase:'idle'|'inviting'|'connecting'|'confirm'|'connected';
  transport?:'bluetooth'|'fips'|'wifi';
  peerKey?:string;
  roomKey?:string;
  roomName?:string;
  canConfirm?:boolean;
  session:string;
  code:string;
  detail:string;
}
export type NeighborDelivery = 'peer' | 'neighborhood';
export interface NeighborPacket {session:string;packet:string}
export interface NeighborPublished {
  session: string; peerKey: string; user: string; wireKey: string; scope: NeighborDelivery; event: string;
}
interface NeighborModule {
  hasNeighborBluetoothLE():boolean;
  hasNeighborFips?():boolean;
  hasMycoNeighbor?():boolean;
  joinMycoNeighbor(account:string, invitation:string):Promise<void>;
  startFipsNeighbor(account:string):Promise<void>;
  neighborIdentityFingerprint(account:string):Promise<string>;
  deleteNeighborIdentity(account:string):Promise<void>;
  neighborStatus():Promise<NeighborLinkState>;
  startBluetoothNeighbor(account:string):Promise<void>;
  hostNeighbor(account:string):Promise<string>;
  joinNeighbor(invitation:string,account:string):Promise<void>;
  approveNeighbor(session:string,code:string):Promise<void>;
  closeNeighborSession(session:string):Promise<void>;
  closeNeighbor():Promise<void>;
  ackNeighbor(session:string,wireKey:string,scope:NeighborDelivery,id:string):Promise<void>;
  setNeighborRoutes(registration:string,routes:string):Promise<void>;
  sendNeighborControl(session:string,packet:string):Promise<void>;
  sendNeighborUpdate(session:string,wireKey:string,eventJson:string):Promise<boolean>;
  sendNeighborEvent(session:string,wireKey:string,scope:NeighborDelivery,event:string):Promise<void>;
  addListener(name:'onNeighborState',cb:(state:NeighborLinkState)=>void):{remove():void};
  addListener(name:'onNeighborPublished',cb:(packet:NeighborPublished)=>void):{remove():void};
  addListener(name:'onNeighborPacket',cb:(packet:NeighborPacket)=>void):{remove():void};
}
const native=()=>requireNativeModule<NeighborModule>('HypergolicNappletHost');
export const neighborLink={
  proximity:()=>proximitySupport(Platform.OS,Platform.Version,()=>native().hasNeighborBluetoothLE()),
  supportsFips:()=>native().hasNeighborFips?.() === true,
  supportsMycoRoom:()=>native().hasMycoNeighbor?.() === true,
  joinMycoRoom:(account:string,invitation:string)=>native().joinMycoNeighbor(account,invitation),
  fips:(account:string)=>native().startFipsNeighbor(account),
  identityFingerprint:(account:string)=>native().neighborIdentityFingerprint(account),
  deleteIdentity:(account:string)=>native().deleteNeighborIdentity(account),
  status:()=>native().neighborStatus(),
  bluetooth:(account:string)=>native().startBluetoothNeighbor(account),
  host:(account:string)=>native().hostNeighbor(account),
  join:(invitation:string,account:string)=>native().joinNeighbor(invitation,account),
  approve:(session:string,code:string)=>native().approveNeighbor(session,code),
  closeSession:(session:string)=>native().closeNeighborSession(session),
  close:()=>native().closeNeighbor(),
  acknowledge:(session:string,wireKey:string,scope:NeighborDelivery,id:string)=>native().ackNeighbor(session,wireKey,scope,id),
  setRoutes:(registration:string,routes:string)=>native().setNeighborRoutes(registration,routes),
  control:(session:string,payload:object)=>native().sendNeighborControl(session,JSON.stringify(payload)),
  update:(session:string,wire:string,event:string)=>native().sendNeighborUpdate(session,wire,event),
  forward:(session:string,wireKey:string,scope:NeighborDelivery,event:string)=>native().sendNeighborEvent(session,wireKey,scope,event),
  observeState(cb:(state:NeighborLinkState)=>void) { const sub=native().addListener('onNeighborState',cb);return ()=>sub.remove(); },
  observePublished(cb:(event:NeighborPublished)=>void) { const sub=native().addListener('onNeighborPublished',cb);return ()=>sub.remove(); },
  observePacket(cb:(packet:NeighborPacket)=>void) { const sub=native().addListener('onNeighborPacket',cb);return ()=>sub.remove(); },
};
