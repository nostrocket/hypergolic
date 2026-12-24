import {authorityEvents} from '../runtime/authority-events.ts';
import {allowsReviewedData} from '../runtime/reviewed-data-access.ts';
import type {ApprovalOrigin,NativeTakenApproval,NativeApprovalLeasePort,TrustedApprovalOwner} from '../security/approval-service.ts';
import type {OutboxPublicationPlan,createOutboxPublicationPlanner} from './publication-plan.ts';
import {isConversationText} from '../security/private-message.ts';
import {isNeighborhoodAddress} from '../neighbor/address.ts';
import {captureEventSnapshot} from '../security/event-snapshot.ts';
import {DurableDeliveryError, type DeliveryReservation, type DurableDelivery} from './durable-delivery.ts';
import {OutboxPublicationError} from './publication-contract.ts';
export type OutboxPublicationPlanner=ReturnType<typeof createOutboxPublicationPlanner>;
type Preparing=Readonly<{taken:NativeTakenApproval;controller:AbortController}>;
/** Preparing requests reserve presentation capacity but cannot be reviewed or signed. */
export class OutboxApprovalPreparation {
  private rows:Preparing[]=[];
  private readonly native:NativeApprovalLeasePort;
  private readonly owner:TrustedApprovalOwner;
  private readonly planner:OutboxPublicationPlanner|undefined;
  private readonly foreground:()=>boolean;
  private readonly ready:(taken:NativeTakenApproval,plan:OutboxPublicationPlan,conversation?:string,delivery?:DeliveryReservation)=>void;
  private readonly changed:()=>void;
  private readonly delivery?: DurableDelivery;
  constructor(native:NativeApprovalLeasePort,owner:TrustedApprovalOwner,planner:OutboxPublicationPlanner|undefined,
    foreground:()=>boolean,ready:(taken:NativeTakenApproval,plan:OutboxPublicationPlan,conversation?:string,delivery?:DeliveryReservation)=>void,changed:()=>void,delivery?:DurableDelivery){
    this.native=native;this.owner=owner;this.planner=planner;this.foreground=foreground;this.ready=ready;this.changed=changed;this.delivery=delivery;
  }
  origins():readonly ApprovalOrigin[]{return this.rows.map(row=>row.taken.origin);}
  start(taken:NativeTakenApproval):boolean {
    if(!this.planner||!this.native.prepareOutbox||!this.native.failOutbox||!this.native.publishOutbox)return false;
    const row=Object.freeze({taken,controller:new AbortController()});this.rows.push(row);this.changed();void this.resolve(row);return true;
  }
  private active(row:Preparing):void {
    this.owner.assertActive(row.taken.origin,'outbox');
    if(!this.foreground()||!this.rows.includes(row)||row.controller.signal.aborted||!this.native.isLive(row.taken.lease))throw new Error('APPROVAL_DENIED');
  }
  private async resolve(row:Preparing):Promise<void>{
    const {taken,controller}=row,unwatch=authorityEvents.watch(()=>{try{this.active(row);}catch{this.cancel(origin=>origin===taken.origin);}});
    let reservation: DeliveryReservation | undefined;
    try {
      this.active(row);
      const request = taken.outboxRequest!;
      const address = request.options.relays[0];
      // Private routing never enters public relay discovery. Native approval validates the live, scoped address.
      const privateOnly = isNeighborhoodAddress(address) && request.options.relays.length === 1 &&
        !request.options.toOutbox && !request.options.toInboxes.length;
      let room: string|void = undefined;
      if (privateOnly) {
        const registration=taken.outboxRegistration;
        if (!registration || !this.native.bindNeighborDestination ||
            registration.fixture!=='published' || !registration.domains.includes('neighbor') ||
            !registration.domains.includes('outbox')) throw new Error('APPROVAL_DENIED');
        room = await this.native.bindNeighborDestination(registration,address,()=>this.owner.assertActive(taken.origin,'outbox'));
        this.active(row);
      }
      const plan: OutboxPublicationPlan = privateOnly ? {
        requestId:request.id, event:captureEventSnapshot(request.event,taken.origin.user,[address],true),
        destinations:[{relay:address,sources:[{kind:'explicit'}]}], requiredInboxes:[], ownSource:'skipped', ancillary:null,
      } : await this.planner!.plan(request,taken.origin.user,controller.signal,()=>this.active(row));
      this.active(row);
      if (!privateOnly && !JSON.stringify(plan.event.event).toLowerCase().includes('neighborhood:') &&
          this.delivery && taken.outboxRegistration && allowsReviewedData(taken.outboxRegistration, 'outbox')) {
        reservation = await this.delivery.reserve(request,taken.origin,()=>this.active(row),() => {
          controller.abort();
          try {this.native.cancel(taken.lease);} catch { /* Native lifecycle also revokes the lease. */ }
        });
      }
      this.active(row);
      if(!this.native.prepareOutbox!(taken.lease,plan))throw new Error('APPROVAL_DENIED');this.active(row);
      this.ready(taken,plan,room && isConversationText(plan.event.event) ? room : undefined,reservation);
      reservation=undefined;
    } catch(error) {
      if(this.rows.includes(row))try{this.native.failOutbox!(taken.lease,error instanceof OutboxPublicationError || error instanceof DurableDeliveryError ? error.message : 'approval denied');}catch{try{this.native.cancel(taken.lease);this.native.finish(taken.lease);}catch{/* Native revocation wins. */}}
    } finally {reservation?.release();unwatch();controller.abort();this.rows=this.rows.filter(value=>value!==row);this.changed();}
  }
  cancel(matches:(origin:ApprovalOrigin)=>boolean):void {
    const removed=this.rows.filter(row=>matches(row.taken.origin));this.rows=this.rows.filter(row=>!matches(row.taken.origin));
    for(const row of removed){row.controller.abort();try{this.native.cancel(row.taken.lease);}catch{/* Continue cleanup. */}try{this.native.finish(row.taken.lease);}catch{/* Native expiry remains authoritative. */}}
    if(removed.length)this.changed();
  }
  refresh():void {this.cancel(origin=>{const row=this.rows.find(value=>value.taken.origin===origin)!;try{return !this.native.isLive(row.taken.lease);}catch{return true;}});}
}
