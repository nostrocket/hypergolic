import {requireNativeModule} from 'expo';

export interface NeighborLinkState {
  phase:'idle'|'inviting'|'connecting'|'confirm'|'connected';
  transport?:'bluetooth'|'wifi';
  canConfirm?:boolean;
  session:string;
  code:string;
  detail:string;
}
interface NeighborPacket {session:string;packet:string}
interface NeighborModule {
  neighborStatus():Promise<NeighborLinkState>;
  startBluetoothNeighbor():Promise<void>;
  hostNeighbor():Promise<string>;
  joinNeighbor(invitation:string):Promise<void>;
  approveNeighbor():Promise<void>;
  closeNeighbor():Promise<void>;
  ackNeighbor(session:string,id:string):Promise<void>;
  addListener(name:'onNeighborState',cb:(state:NeighborLinkState)=>void):{remove():void};
  addListener(name:'onNeighborPacket',cb:(packet:NeighborPacket)=>void):{remove():void};
}
const native=()=>requireNativeModule<NeighborModule>('HypergolicNappletHost');
export const neighborLink={
  status:()=>native().neighborStatus(),
  bluetooth:()=>native().startBluetoothNeighbor(),
  host:()=>native().hostNeighbor(),
  join:(invitation:string)=>native().joinNeighbor(invitation),
  approve:()=>native().approveNeighbor(),
  close:()=>native().closeNeighbor(),
  acknowledge:(session:string,id:string)=>native().ackNeighbor(session,id),
  observeState(cb:(state:NeighborLinkState)=>void) { const sub=native().addListener('onNeighborState',cb);return ()=>sub.remove(); },
  observePacket(cb:(packet:NeighborPacket)=>void) { const sub=native().addListener('onNeighborPacket',cb);return ()=>sub.remove(); },
};
