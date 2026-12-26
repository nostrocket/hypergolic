import type { ReviewSlot } from './review-slot';
import {useEffect, useState} from 'react';
import { VaultError } from '../security/identity-vault-model';
import { isSignerFailureCode, signerFailureMessage } from '../security/signing-methods';
import {PublicationUncertainError,type ApprovalItem,type ApprovalReview,type ApprovalService} from '../security/approval-service';
import type {OutboxPublicationReceipt} from '../outbox/publication-receipt';
import type {RelayOutcome} from '../network/relay-service';
import {appDataPublicationStatus} from './app-data-publication-status';
type Presentation=Readonly<{service:ApprovalService;epoch:number;id:string;sessionId:string;held:ApprovalItem|null;busy:boolean;receipt:OutboxPublicationReceipt|null;outcome:string|null}>;
function publicationStatus(results:readonly RelayOutcome[]):string {
 let accepted=0,unknown=0;
 for(const row of results){if(row.status==='accepted')accepted++;if(row.status==='unknown')unknown++;}
 if(results.length>0&&accepted===results.length)return `Published to ${accepted} ${accepted===1?'relay':'relays'}.`;
 if(accepted>0)return `Published to ${accepted} of ${results.length} relays.${unknown?' Other delivery could not be confirmed.':''}`;
 return unknown?'Publication could not be confirmed.':'No relay accepted the event.';
}
/** State belongs to its captured identity epoch and service. Old completions cannot replace a newer request. */
export function useApprovalPresentation(service:ApprovalService,epoch:number,reviewSlot?:ReviewSlot){
 const [stored,setStored]=useState<Presentation|null>(null);
 const state=stored?.epoch===epoch&&stored.service===service?stored:null;
 useEffect(() => {
  if (!state?.outcome) return;
  const timer = setTimeout(() => setStored(current => current === state ? null : current), 8_000);
  return () => clearTimeout(timer);
 }, [state]);
 const approve=(item:ApprovalItem,review:ApprovalReview)=>{
  if(reviewSlot ? !reviewSlot.holdApproval(item) : state?.busy)return;
  const pending:Presentation={service,epoch,id:item.id,sessionId:item.origin.sessionId,held:item,busy:true,receipt:null,outcome:null};setStored(pending);
  void service.approve(item.id,review).then(results=>{
   const report=service.outboxReceipt(results);
   const complete=results.length>0&&results.every(row=>row.status==='accepted');
   if (report?.primary.ok && (item.conversation || (report.response.eventId && !report.response.event))) {
    reviewSlot?.releaseApproval(item.id);
    setStored(current=>current===pending?null:current);
    return;
   }
   // Every relay accepted: the short status says it all. Anything less keeps the full results.
   const receipt=complete?null:report,outcome=receipt?null:item.appData?appDataPublicationStatus(results):publicationStatus(results);
   if(!receipt)reviewSlot?.releaseApproval(item.id);
   setStored(current=>current===pending?{...pending,held:null,busy:false,receipt,outcome}:current);
  }).catch(error=>{
   reviewSlot?.releaseApproval(item.id);
   // The user made this choice in the native review, so it needs no message.
   const chosen=error instanceof VaultError&&(error.code==='REVIEW_DECLINED'||error.code==='REVIEW_PAUSED');
   const outcome=chosen?null:error instanceof PublicationUncertainError?'The event may have been published.':error instanceof VaultError&&isSignerFailureCode(error.code)?signerFailureMessage(error.code):'Approval was not completed.';
   setStored(current=>current===pending?{...pending,held:null,busy:false,outcome}:current);
  });
 };
 return {id:state?.id??null,sessionId:state?.sessionId??null,held:state?.held??null,busy:state?.busy??false,receipt:state?.receipt??null,outcome:state?.outcome??null,approve,
  dismissReceipt:()=>{
   if(state?.receipt)reviewSlot?.releaseApproval(state.id);
   setStored(current=>current===state&&current?{...current,receipt:null}:current);
  },
  dismissOutcome:()=>setStored(current=>current===state&&current?{...current,outcome:null}:current)};
}
